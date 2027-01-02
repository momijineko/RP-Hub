import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const providers = require('../assets/js/image-providers.js');
const assetsApi = require('../assets/js/image-assets.js');
const generationApi = require('../assets/js/image-generation.js');
const sta1n = require('../assets/js/image-drivers/sta1n-nai.js');
const openai = require('../assets/js/image-drivers/openai-images.js');
const aihubmix = require('../assets/js/image-drivers/aihubmix.js');

globalThis.window = globalThis.window || {};
window.RPHubImageProviders = providers;
window.RPHubImageAssets = assetsApi;
window.RPHubImageGeneration = generationApi;
window.RPHubImageDrivers = { 'sta1n-nai': sta1n, 'openai-images': openai, 'aihubmix': aihubmix };

test('startup migration is lossless, isolated from settings and idempotent on rerun', () => {
    const legacy = {
        apiKey: 'chat-key-123456',
        imageGenKey: 'legacy-image-token',
        imageModel: 'nai-diffusion-5-full',
        imageStyle: 'custom',
        customImageArtists: 'artist:mine',
        imageSize: '横图',
        imageGenCount: 5
    };
    const r1 = providers.migrateLegacyImageSettings(legacy, {});
    assert.equal(r1.keys['sta1n-nai'], 'legacy-image-token');
    assert.equal(r1.settingsPatch.imageGenKey, '');
    assert.equal(r1.settingsPatch.imageProviders['sta1n-nai'].model, 'nai-diffusion-5-full');
    assert.equal(r1.settingsPatch.imageProviders['sta1n-nai'].style, 'custom');
    assert.equal(r1.settingsPatch.imageProviders['sta1n-nai'].customImageArtists, 'artist:mine');
    assert.equal(r1.settingsPatch.imageProviders['sta1n-nai'].size, '横图');
    assert.equal(r1.settingsPatch.imageGenCount, 5);
    assert.ok(!Object.hasOwn(r1.settingsPatch, 'apiKey'));
    assert.ok(!JSON.stringify(r1.settingsPatch).includes('chat-key-123456'));

    // Rerun on migrated settings (with legacy imageGenKey deleted) must not overwrite stored keys.
    const cleaned = { ...legacy, ...r1.settingsPatch };
    delete cleaned.imageGenKey;
    const r2 = providers.migrateLegacyImageSettings(cleaned, r1.keys);
    assert.equal(r2.keys['sta1n-nai'], 'legacy-image-token');
    assert.equal(r2.migrated, false);
});

test('backup preference migration never leaks or overwrites local keys', () => {
    const backup = {
        imageModel: 'nai-diffusion-5-full',
        imageStyle: 'anime',
        imageSize: '方图',
        imageGenCount: 4,
        imageGenKey: 'attacker-token-999'
    };
    const patch = providers.migrateLegacyBackupPreferences(backup);
    assert.equal(patch.imageProviders['sta1n-nai'].model, 'nai-diffusion-5-full');
    assert.ok(!('imageGenKey' in patch));
    assert.ok(!('key' in patch.imageProviders['sta1n-nai']));
    assert.ok(!JSON.stringify(patch).includes('attacker-token-999'));
});

test('service generate + resolveHistoryImage keeps keys isolated and never cross-uses other providers', async () => {
    const memory = new Map();
    const adapter = {
        get: k => memory.get(k),
        set: (k, v) => { memory.set(k, v); },
        delete: k => memory.delete(k),
        keys: () => [...memory.keys()]
    };
    const assetStore = assetsApi.createAssetStore({ storageAdapter: adapter });
    const requests = [];
    const fetchImpl = async (url, opts = {}) => {
        requests.push({ url: String(url), method: opts.method || 'GET', body: opts.body, headers: opts.headers });
        if (String(url).includes('/images/generations')) {
            return { ok: true, status: 200, json: async () => ({ data: [{ b64_json: Buffer.from('hello-png').toString('base64') }] }) };
        }
        return { ok: true, status: 200, blob: async () => new Blob(['img'], { type: 'image/png' }) };
    };
    const service = generationApi.createImageGenerationService({
        drivers: window.RPHubImageDrivers,
        providers: {
            imageProviders: {
                'sta1n-nai': { id: 'sta1n-nai', driver: 'sta1n-nai', baseUrl: 'https://nai.sta1n.cn' },
                'sta1n-ai': { id: 'sta1n-ai', driver: 'openai-images', baseUrl: 'https://sta1n.ai/v1' },
                'custom-xyz': { id: 'custom-xyz', driver: 'openai-images', baseUrl: 'https://other.example/v1' }
            }
        },
        keys: id => ({ 'sta1n-nai': 'nai-token', 'sta1n-ai': 'ai-token' }[id] || ''),
        assets: assetStore,
        fetchImpl
    });

    // Exercise service.generate() end-to-end for openai-images: it must resolve sta1n-ai's own key,
    // never borrow nai-token, and download any image bytes without leaking another provider's key.
    const openaiRec = await service.generate({
        providerId: 'sta1n-ai',
        model: 'gpt-image-1',
        prompt: 'cat'
    });
    assert.equal(openaiRec.status, 'done');
    assert.ok(openaiRec.blob, 'service.generate should return a Blob from b64_json');
    const genRequests = requests.filter(r => r.url.includes('/images/generations'));
    assert.equal(genRequests.length, 1);
    assert.equal(genRequests[0].url, 'https://sta1n.ai/v1/images/generations');
    assert.equal(genRequests[0].headers.Authorization, 'Bearer ai-token');
    assert.ok(!JSON.stringify(requests).includes('nai-token'));

    // A provider without its own key must not fall back to sta1n-nai's key either.
    const customRec = await service.generate({
        providerId: 'custom-xyz',
        model: 'gpt-image-1',
        prompt: 'dog',
        authType: 'none'
    });
    assert.equal(customRec.status, 'done');
    assert.equal(requests.at(-1).headers.Authorization, undefined);
    assert.ok(!JSON.stringify(requests.at(-1).headers).includes('nai-token'));
    assert.ok(!JSON.stringify(requests.at(-1).headers).includes('ai-token'));

    // Cross-provider history must not be fetched via sta1n-nai or current provider key.
    const missing = await service.resolveHistoryImage({ providerId: 'custom-xyz', id: 'remote-job-1' });
    assert.equal(missing.source, 'missing');
    // sta1n-nai without local key -> missing, even with other provider key present.
    const serviceNoNai = generationApi.createImageGenerationService({
        providers: {}, keys: id => (id === 'custom-xyz' ? 'other-key' : '')
    });
    const noKey = await serviceNoNai.resolveHistoryImage({ id: 'legacy-job' }, { keys: { 'custom-xyz': 'other-key' } });
    assert.equal(noKey.source, 'missing');

    // sta1n-nai local key present -> driver-job recovery
    const legacy = await service.resolveHistoryImage({ id: 'legacy-job', imageUrl: 'https://nai.sta1n.cn/api/jobs/legacy-job/content?token=old' });
    assert.equal(legacy.source, 'driver-job');
    assert.equal(legacy.jobId, 'legacy-job');
});

test('main app.js wiring, script order and workshop message bridge meet security contracts', () => {
    const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const appJs = readFileSync(new URL('../assets/js/app.js', import.meta.url), 'utf8');
    const charHtml = readFileSync(new URL('../character/index.html', import.meta.url), 'utf8');
    const backupJs = readFileSync(new URL('../assets/js/local-backup.js', import.meta.url), 'utf8');
    const cloudJs = readFileSync(new URL('../assets/js/cloud-backup.js', import.meta.url), 'utf8');
    assert.ok(cloudJs.includes('getLocal().'));
    assert.ok(indexHtml.indexOf("'image-zip'") < indexHtml.indexOf("'local-backup'"));
    assert.ok(indexHtml.indexOf("'local-backup'") < indexHtml.indexOf("'cloud-backup'"));

    const order = [
        'image-providers', 'image-assets', 'image-drivers/sta1n-nai',
        'image-drivers/openai-images', 'image-drivers/aihubmix', 'image-generation', 'app'
    ].map(name => indexHtml.indexOf(`'${name}'`));
    assert.ok(order.every(i => i !== -1));
    for (let i = 1; i < order.length; i++) assert.ok(order[i] > order[i - 1], `script order at ${i}`);

    assert.ok(indexHtml.includes("settings.imageProviderId === 'sta1n-nai'"));
    assert.ok(indexHtml.includes(':model-value="settings.imageProviderId"'));
    assert.ok(!indexHtml.includes('v-model="settings.imageGenKey"'));
    assert.ok(appJs.includes("getStoredValue('image_provider_keys')"));
    assert.ok(appJs.includes('migrateLegacyImageSettings'));
    assert.ok(appJs.includes('IMAGE_PROVIDER_STATE'));
    assert.ok(appJs.includes('IMAGE_GENERATE_REQUEST'));
    assert.ok(appJs.includes('IMAGE_GENERATE_RESULT'));
    assert.ok(appJs.includes('sanitizeImageRecord'));
    assert.ok(charHtml.includes('IMAGE_PROVIDER_STATE'));
    assert.ok(charHtml.includes('IMAGE_GENERATE_REQUEST'));
    assert.ok(!charHtml.includes('imageGenKey'));
    assert.ok(backupJs.includes('migrateLegacyBackupPreferences'));
    assert.ok(backupJs.includes('image_provider_keys') || backupJs.includes('local keys are never overwritten'));
});

test('cloud-backup readCloud fetches original cloud blobs verbatim without touching local keys or image settings', async () => {
    const src = readFileSync(new URL('../assets/js/cloud-backup.js', import.meta.url), 'utf8');
    // Keep the original structural contract: cloud read path never touches imageProviders or local keys.
    const start = src.indexOf('const readCloud = async');
    const end = src.indexOf('const useBackup =');
    assert.ok(start !== -1 && end > start);
    const readCloudBody = src.slice(start, end);
    assert.ok(!readCloudBody.includes('imageProvider'));
    assert.ok(!readCloudBody.includes('image_provider_keys'));
    assert.ok(!readCloudBody.includes('settings'));

    // Simulate a real original cloud backup download through readCloud.
    const cardBlob = { uuid: 'cloud-card-1', name: '云端角色', avatar: 'https://example.com/a.png' };
    const chatBlob = [{ role: 'user', content: '你好', generatedImages: [{ tag: 'cat' }] }];
    const encode = value => new TextEncoder().encode(JSON.stringify(value));
    const blobs = new Map();
    for (const [bytes, value] of [[encode(cardBlob), 'card'], [encode(chatBlob), 'chat']]) {
        const hash = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
        blobs.set(hash, { bytes, value });
    }
    const [cardHash, chatHash] = [...blobs.keys()];
    const indexPayload = {
        characters: [{
            uuid: cardBlob.uuid,
            hash: cardHash,
            entries: [{ name: 'chat', id: cardBlob.uuid, hash: chatHash }]
        }]
    };
    const toArrayBuffer = bytes => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const sandbox = {
        window: {
            RPHubStoryBranches: { getStorySessionOwnerId: id => id },
            RPHubStorage: { getStoredValue: async () => [] }
        },
        document: { querySelector: () => ({ content: 'https://cloud.example.com/api/' }) },
        console, URL, JSON, Object, Array, String, Number, Boolean, RegExp, Set, Map, Promise, Date,
        crypto: globalThis.crypto, TextDecoder, TextEncoder, Uint8Array,
        Vue: { reactive: obj => obj },
        fetch: async url => {
            const path = String(url).replace('https://cloud.example.com/api/v1/backup/', '');
            if (path.endsWith('/blobs/' + cardHash)) return { ok: true, arrayBuffer: async () => toArrayBuffer(blobs.get(cardHash).bytes) };
            if (path.endsWith('/blobs/' + chatHash)) return { ok: true, arrayBuffer: async () => toArrayBuffer(blobs.get(chatHash).bytes) };
            return { ok: true, json: async () => indexPayload };
        }
    };
    const committed = [];
    const stored = {
        characters: [{ uuid: 'local-card-1', name: '本地角色' }],
        settings: {
            imageGenKey: 'local-settings-key',
            imageProviderId: 'sta1n-nai',
            imageProviders: { 'sta1n-nai': { model: 'local-model' } }
        }
    };
    const storageMock = sandbox.window.RPHubStorage;
    storageMock.getStoredValue = async name => stored[name];
    storageMock.setWritesPaused = () => {};
    storageMock.commitBackup = async map => {
        committed.push(new Map(map));
        for (const [k, v] of map) stored[k] = v;
    };
    sandbox.location = { reload() {} };
    sandbox.window.RPHubUtils = { generateUUID: () => 'uuid-x' };
    vm.runInNewContext(readFileSync(new URL('../assets/js/local-backup.js', import.meta.url), 'utf8'), sandbox);
    vm.runInNewContext(src, sandbox);
    // Trigger previewBackup without a file so readCloud runs end-to-end.
    const api = sandbox.window.RPHubCloudBackup.useBackup({ saveAll: async () => {}, toast: () => {} });
    api.openBackup('cloud');
    api.backup.restoreKey = '12345678-9012-3456';
    await api.previewBackup(null);
    assert.equal(api.backup.error, '', 'readCloud should succeed: ' + api.backup.error);
    assert.equal(api.backup.preview.count, 1);
    assert.equal(api.backup.preview.chats, 1);

    // Extend to actual cloud import commit: only characters and chats are written, never settings or keys.
    api.backup.includeConfig = false;
    await api.importBackup();
    assert.equal(api.backup.error, '', 'importBackup should succeed: ' + api.backup.error);
    assert.equal(committed.length, 1, 'cloud import should commit once');
    const writtenKeys = [...committed[0].keys()];
    assert.ok(writtenKeys.includes('characters'), 'import commits characters');
    assert.ok(writtenKeys.includes(`chat_${cardBlob.uuid}`), 'import commits chat entries: ' + writtenKeys.join(','));
    assert.ok(writtenKeys.every(k => k === 'characters' || k.startsWith('chat_')), 'only characters and chats written: ' + writtenKeys.join(','));
    assert.ok(!writtenKeys.includes('settings'));
    assert.ok(!writtenKeys.some(k => /key|token|secret/i.test(k)), 'no key storage written: ' + writtenKeys.join(','));
    assert.ok(!JSON.stringify([...committed[0].entries()]).includes('local-settings-key'));
    assert.deepEqual(stored.settings, {
        imageGenKey: 'local-settings-key',
        imageProviderId: 'sta1n-nai',
        imageProviders: { 'sta1n-nai': { model: 'local-model' } }
    });
    assert.ok(stored.characters.some(c => c.uuid === cardBlob.uuid), 'cloud card imported into local characters');
    assert.ok(stored.characters.some(c => c.uuid === 'local-card-1'), 'existing local card preserved');
    assert.deepEqual(JSON.parse(JSON.stringify(stored[`chat_${cardBlob.uuid}`])), chatBlob);
});

test('extracted app.js parses as valid JS and cloud-backup applySnapshot logic runs against fake DB', async () => {
    const appJs = readFileSync(new URL('../assets/js/app.js', import.meta.url), 'utf8');
    assert.doesNotThrow(() => new vm.Script(appJs));

    // Execute cloud-backup IIFE against a minimal mocked window to verify local JSON export whitelist + import isolation.
    const code = readFileSync(new URL('../assets/js/local-backup.js', import.meta.url), 'utf8')
        + '\n' + readFileSync(new URL('../assets/js/cloud-backup.js', import.meta.url), 'utf8');
    const writes = new Map();
    const committed = [];
    const stored = {
        characters: [{ uuid: 'owner-1', name: 'Card' }],
        chat_owner_1: [],
        settings: {
            imageGenKey: 'local-key-in-settings',
            imageProviderId: 'sta1n-nai',
            imageProviders: { 'sta1n-nai': { model: 'old-model' } }
        },
        presets: [], regex: [], global_regex: [], worldinfo: [], global_worldinfo: [],
        global_ui_templates: [], user_profiles: [], user: {}, memory_settings: {}, worldinfo_settings: {},
        active_tools: [], active_profile_id: 'owner-1'
    };
    window.RPHubStoryBranches = { getStorySessionOwnerId: () => 'owner-1' };
    window.RPHubUtils = { generateUUID: () => 'new-uuid-123' };
    window.RPHubStorage = {
        getMainDb: () => ({}),
        getLegacyDb: () => ({}),
        getStorageLogicalKey: k => k,
        readStorageKeys: async () => ['chat_owner-1'],
        getStoredValue: async name => stored[name],
        getScopedStoredValue: async (name, id) => (name === 'chat' ? [
            { role: 'assistant', content: 'hi', generatedImages: [{ tag: 'a', id: 'j1', status: 'done', imageUrl: 'https://nai.sta1n.cn/api/jobs/j1/content?token=secret' }] }
        ] : [{ name: 'chat', scope: 'owner-1' }][name]),
        commitBackup: async (map) => { for (const [k, v] of map) { committed.push([k, v]); stored[k] = v; } },
        setWritesPaused: () => {}
    };
    window.RPHubImageProviders = providers;
    const sandbox = {
        window,
        document: { querySelector: () => null },
        console,
        URL,
        JSON,
        Object,
        Array,
        String,
        Number,
        Boolean,
        RegExp,
        Set,
        Map,
        Promise,
        Date,
        crypto: globalThis.crypto,
        Vue: { reactive: obj => obj },
        Blob,
        Error,
        TextDecoder,
        TextEncoder,
        fetch: globalThis.fetch,
        location: { reload() {} }
    };
    vm.runInNewContext(code, sandbox);
    assert.ok(window.RPHubCloudBackup?.useBackup);

    let downloadedBlob = null;
    window.RPHubCardUtils = { downloadBlob: (blob) => { downloadedBlob = blob; } };
    // Also stub crypto.randomUUID for custom ID remap.
    sandbox.crypto = globalThis.crypto;

    // Re-extract snapshot through collect (export path) and assert whitelist + URL sanitization.
    const storeRef = sandbox.window.RPHubStorage.getStoredValue;
    const calls = [];
    // Patch getStoredValue to also capture non-whitelisted keys (like imageGenKey inside settings) from backup export.
    const api = window.RPHubCloudBackup.useBackup({ saveAll: async () => {}, toast: () => {} });
    api.openBackup('export');
    await api.exportLocalBackup();
    assert.ok(downloadedBlob, 'export should download a JSON file: ' + api.backup.error);
    const exported = JSON.parse(await downloadedBlob.text());
    assert.ok(exported.config.settings.imageProviders);
    assert.equal(exported.config.settings.imageGenKey, undefined);
    assert.ok(!JSON.stringify(exported).includes('local-key-in-settings'));
    assert.ok(!JSON.stringify(exported).includes('token=secret'));
    assert.ok(!JSON.stringify(exported).includes('token='));

    // Simulate legacy backup import with includeConfig=true: local keys are never touched, legacy prefs map to sta1n-nai.
    committed.length = 0;
    const legacySnapshot = {
        format: 'rp-hub-local-backup', version: 1, createdAt: new Date().toISOString(),
        items: [],
        config: {
            settings: {
                imageModel: 'nai-diffusion-5-full', imageStyle: 'custom', customImageArtists: 'artist:legacy',
                imageSize: '横图', imageGenCount: 6, imageGenKey: 'foreign-backup-key'
            },
            presets: [], regex: [], global_regex: [], worldinfo: [], global_worldinfo: [], global_ui_templates: [],
            user_profiles: [], user: {}, memory_settings: {}, worldinfo_settings: {}, active_tools: [], active_profile_id: ''
        }
    };
    // previewBackup expects validate() to pass for items+config.
    sandbox.File = class {
        constructor(text, name) { this._text = text; this.name = name; }
        async text() { return this._text; }
    };
    api.openBackup('local');
    await api.previewBackup(new sandbox.File(JSON.stringify(legacySnapshot), 'legacy.json'));
    api.backup.includeConfig = true;
    // Patch location.reload to no-op already in sandbox; run importBackup
    await api.importBackup();
    const settingsWrite = committed.find(([k]) => k === 'settings');
    assert.ok(settingsWrite, 'import wrote settings');
    const written = settingsWrite[1];
    assert.equal(written.imageProviders['sta1n-nai'].model, 'nai-diffusion-5-full');
    assert.equal(written.imageProviders['sta1n-nai'].size, '横图');
    assert.equal(written.imageGenCount, 6);
    assert.ok(committed.every(([k]) => k !== 'image_provider_keys'));
    assert.ok(!JSON.stringify(written).includes('foreign-backup-key'));
    // Ensure local settings' non-image fields remain intact.
});


test('regression 1: cloud-backup custom-* origin pair must match per field and require valid baseUrl', async () => {
    const code = readFileSync(new URL('../assets/js/local-backup.js', import.meta.url), 'utf8')
        + '\n' + readFileSync(new URL('../assets/js/cloud-backup.js', import.meta.url), 'utf8');
    const makeStored = localProviders => ({
        characters: [],
        settings: { imageProviderId: 'custom-local', imageProviderVersion: 1, imageProviders: localProviders },
        presets: [], regex: [], global_regex: [], worldinfo: [], global_worldinfo: [], global_ui_templates: [],
        user_profiles: [], user: {}, memory_settings: {}, worldinfo_settings: {}, active_tools: [], active_profile_id: ''
    });
    const runImport = async (localSlot, backupSlot) => {
        const stored = makeStored({ 'custom-1': localSlot });
        let generated = 0;
        const committed = [];
        const sandbox = {
            window: {
                RPHubStoryBranches: { getStorySessionOwnerId: id => id },
                RPHubUtils: { generateUUID: () => 'new-uuid-' + (++generated) },
                RPHubImageProviders: { ...providers, createCustomProviderId: () => 'custom-remapped-' + (++generated) },
                RPHubStorage: {
                    getStoredValue: async name => stored[name],
                    setWritesPaused: () => {},
                    commitBackup: async map => { for (const [k, v] of map) { committed.push([k, v]); stored[k] = v; } }
                },
                rebindTavernBooks: async () => {}
            },
            document: { querySelector: () => null },
            console, URL, JSON, Object, Array, String, Number, Boolean, RegExp, Set, Map, Promise, Date,
            crypto: globalThis.crypto, Blob, Error, TextDecoder, TextEncoder, URLSearchParams,
            Vue: { reactive: obj => obj },
            location: { reload() {} }
        };
        vm.runInNewContext(code, sandbox);
        const snapshot = {
            format: 'rp-hub-local-backup', version: 1, createdAt: new Date().toISOString(), items: [],
            config: {
                settings: { imageProviderVersion: 1, imageProviderId: 'custom-1', imageProviders: { 'custom-1': backupSlot } },
                presets: [], regex: [], global_regex: [], worldinfo: [], global_worldinfo: [], global_ui_templates: [],
                user_profiles: [], user: {}, memory_settings: {}, worldinfo_settings: {}, active_tools: [], active_profile_id: ''
            }
        };
        sandbox.File = class {
            constructor(text, name) { this._text = text; this.name = name; }
            async text() { return this._text; }
        };
        const api = sandbox.window.RPHubCloudBackup.useBackup({ saveAll: async () => {}, toast: () => {} });
        api.openBackup('local');
        await api.previewBackup(new sandbox.File(JSON.stringify(snapshot), 'b.json'));
        api.backup.includeConfig = true;
        await api.importBackup();
        assert.equal(api.backup.error, '', 'import error: ' + api.backup.error);
        return committed.find(([k]) => k === 'settings')[1];
    };

    // Same unordered origin set {https://a.example, https://b.example} but swapped base/override: must remap.
    const swapped = await runImport(
        { id: 'custom-1', driver: 'openai-images', baseUrl: 'https://a.example/v1', params: { endpointOverride: 'https://b.example/gen' } },
        { id: 'custom-1', driver: 'openai-images', baseUrl: 'https://b.example/v1', params: { endpointOverride: 'https://a.example/gen' } }
    );
    assert.ok(swapped.imageProviders['custom-remapped-1'], 'swapped base/override origins must get a new custom id');
    assert.equal(swapped.imageProviderId, 'custom-remapped-1');

    // Invalid baseUrl even with absolute endpointOverride: origin unconfirmed -> new custom id.
    const invalidBase = await runImport(
        { id: 'custom-1', driver: 'openai-images', baseUrl: 'https://a.example/v1' },
        { id: 'custom-1', driver: 'openai-images', baseUrl: 'not-a-url', params: { endpointOverride: 'https://a.example/gen' } }
    );
    assert.ok(invalidBase.imageProviders['custom-remapped-1'], 'invalid baseUrl must remap to a new custom id');

    // Identical baseUrl + overrideOrigin: keeps same custom id without touching local key.
    const same = await runImport(
        { id: 'custom-1', driver: 'openai-images', baseUrl: 'https://a.example/v1/', params: { endpointOverride: 'https://a.example/gen' } },
        { id: 'custom-1', driver: 'openai-images', baseUrl: 'https://a.example/other', params: { endpointOverride: 'https://a.example/gen?token=x' } }
    );
    assert.ok(same.imageProviders['custom-1'], 'matching baseOrigin and overrideOrigin should keep id');
    assert.ok(!same.imageProviders['custom-remapped-1']);
});

test('regression 2: cloud-backup relative image URLs keep trailing slash and parent dirs', async () => {
    const code = readFileSync(new URL('../assets/js/local-backup.js', import.meta.url), 'utf8')
        + '\n' + readFileSync(new URL('../assets/js/cloud-backup.js', import.meta.url), 'utf8');
    let downloadedBlob = null;
    const stored = {
        characters: [{ uuid: 'owner-rel', name: 'Rel', avatar: 'render/#preview' }],
        settings: {},
        presets: [], regex: [], global_regex: [], worldinfo: [], global_worldinfo: [], global_ui_templates: [],
        user_profiles: [], user: {}, memory_settings: {}, worldinfo_settings: {}, active_tools: [], active_profile_id: ''
    };
    const sandbox = {
        window: {
            RPHubStoryBranches: { getStorySessionOwnerId: id => id },
            RPHubStorage: {
                getMainDb: () => ({}), getLegacyDb: () => ({}),
                getStorageLogicalKey: k => k, readStorageKeys: async () => ['chat_owner-rel'],
                getStoredValue: async name => stored[name],
                getScopedStoredValue: async () => [{ role: 'assistant', content: 'x', generatedImages: [
                    { tag: 'a', status: 'done', imageUrl: '../images/avatar.png#preview' },
                    { tag: 'b', status: 'done', imageUrl: 'render/#preview?size=2&token=secret' }
                ] }]
            },
            RPHubImageProviders: providers
        },
        document: { querySelector: () => null },
        console, URL, JSON, Object, Array, String, Number, Boolean, RegExp, Set, Map, Promise, Date,
        crypto: globalThis.crypto, Blob, Error, TextDecoder, TextEncoder, URLSearchParams,
        Vue: { reactive: obj => obj },
        location: { reload() {} },
        RPHubCardUtils: { downloadBlob: blob => { downloadedBlob = blob; } }
    };
    sandbox.window.RPHubCardUtils = sandbox.RPHubCardUtils;
    vm.runInNewContext(code, sandbox);
    const api = sandbox.window.RPHubCloudBackup.useBackup({ saveAll: async () => {}, toast: () => {} });
    await api.exportLocalBackup();
    assert.ok(downloadedBlob);
    const exported = JSON.parse(await downloadedBlob.text());
    assert.equal(exported.items[0].card.avatar, 'render/');
    const imgs = exported.items[0].entries[0].value[0].generatedImages;
    assert.equal(imgs[0].imageUrl, '../images/avatar.png');
    // Sensitive token query still rejected by credential guard.
    assert.equal(imgs[1].imageUrl, '');
});

test('regression 4 & 8: workshop public URL checks and per-card asset URL acquire in app.js', async () => {
    const appJs = readFileSync(new URL('../assets/js/app.js', import.meta.url), 'utf8');

    // Extract resolveWorkshopPublicImageUrl + handleWorkshopImageRequest verbatim and run in vm.
    const start = appJs.indexOf('const SIGNED_OR_QUERY_RE');
    const end = appJs.indexOf('let workshopImportPending = false;');
    assert.ok(start !== -1 && end > start);
    const slice = appJs.slice(start, end);
    const runWorkshop = async record => {
        const replies = [];
        const sandbox = {
            isTrustedGeneratorEvent: () => true,
            colabDefault: { value: false },
            workshopImageControllers: new Map(),
            workshopObjectUrls: new Map(),
            settings: { imageProviderId: 'custom-x', imageStyle: 'anime', imageProviders: { 'custom-x': { driver: 'openai-images' } } },
            imageProviderKeys: { 'custom-x': 'k' },
            imageGenerationService: { generate: async () => record },
            buildImageSnapshot: () => ({}),
            cardUtils: { blobToDataUrl: async () => 'data:image/png;base64,QQ==' },
            RPHubImageGeneration: { sanitizeError: e => String(e?.message || e) },
            AbortController, URL, console, String, Boolean, Number, RegExp
        };
        vm.runInNewContext(slice + '\nthis.runReq = handleWorkshopImageRequest;', sandbox);
        await sandbox.runReq({ data: { requestId: 'req-1', tag: 'cat' }, origin: 'https://app.example', source: { postMessage: p => replies.push(p) } });
        return replies[0];
    };

    assert.equal((await runWorkshop({ status: 'done', imageUrl: 'https://cdn.example/api/jobs/' })).status, 'failed');
    assert.equal((await runWorkshop({ status: 'done', imageUrl: 'https://cdn.example/api/jobs' })).status, 'failed');
    assert.equal((await runWorkshop({ status: 'done', imageUrl: 'https://cdn.example/api/jobs/job-1/content' })).status, 'failed');
    assert.equal((await runWorkshop({ status: 'done', imageUrl: 'https://cdn.example/generate' })).status, 'failed');

    // CORS fallback of signed URL: imageUrl had query stripped, displayUrl still carries signed query -> failed.
    const signedFallback = await runWorkshop({
        status: 'done',
        imageUrl: 'https://cdn.example/pics/cat.png',
        displayUrl: 'https://cdn.example/pics/cat.png?Expires=123&Signature=abc'
    });
    assert.equal(signedFallback.status, 'failed');
    // Plain public image URL without query credentials is still accepted.
    const publicOk = await runWorkshop({ status: 'done', imageUrl: 'https://cdn.example/pics/cat.png' });
    assert.equal(publicOk.status, 'done');
    assert.equal(publicOk.imageUrl, 'https://cdn.example/pics/cat.png');

    // Item 8: verify per-card acquire via the real object URL registry.
    const loopStart = appJs.indexOf('if (finalRecord.assetId && finalRecord.blob) {');
    const loopEnd = appJs.indexOf('} else {', loopStart);
    assert.ok(loopStart !== -1 && loopEnd > loopStart);
    const loopCode = appJs.slice(loopStart, loopEnd) + '}';
    let created = 0;
    const revoked = [];
    const origCreate = URL.createObjectURL, origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = () => 'blob:mock-' + (++created);
    URL.revokeObjectURL = u => { revoked.push(u); };
    try {
        const registry = assetsApi.createObjectUrlRegistry();
        const bound = new Map();
        const makeCard = () => ({ isConnected: true });
        const releaseCardObjectUrl = card => {
            if (bound.has(card)) { registry.release('asset-1'); bound.delete(card); }
        };
        const renderGeneratedImageState = (card, state) => { bound.set(card, state.src); };
        const cards = [makeCard(), makeCard()];
        const task = { cards: new Set(cards) };
        const finalRecord = { status: 'done', id: 'j1', assetId: 'asset-1', blob: new Blob(['x']) };
        const fn = new Function('imageObjectUrlRegistry', 'renderGeneratedImageState', 'finalRecord', 'task', loopCode);
        fn(registry, renderGeneratedImageState, finalRecord, task);
        assert.equal(created, 1, 'registry reuses one Object URL for same assetId');
        // Release first card -> must NOT revoke URL while second card is still using it.
        releaseCardObjectUrl(cards[0]);
        assert.deepEqual(revoked, [], 'Object URL must stay alive while another card is mounted');
        releaseCardObjectUrl(cards[1]);
        assert.deepEqual(revoked, ['blob:mock-1']);
    } finally {
        URL.createObjectURL = origCreate;
        URL.revokeObjectURL = origRevoke;
    }
});

test('regression 4 (cross-layer): signed URL CORS failure propagates imageUrlStripped and fails workshop avatar', async () => {
    const appJs = readFileSync(new URL('../assets/js/app.js', import.meta.url), 'utf8');
    const start = appJs.indexOf('const SIGNED_OR_QUERY_RE');
    const end = appJs.indexOf('let workshopImportPending = false;');
    const slice = appJs.slice(start, end);
    const runWorkshop = async record => {
        const replies = [];
        const sandbox = {
            isTrustedGeneratorEvent: () => true,
            colabDefault: { value: false },
            workshopImageControllers: new Map(),
            workshopObjectUrls: new Map(),
            settings: { imageProviderId: 'custom-x', imageStyle: 'anime', imageProviders: { 'custom-x': { driver: 'openai-images' } } },
            imageProviderKeys: { 'custom-x': 'k' },
            imageGenerationService: { generate: async () => record },
            buildImageSnapshot: () => ({}),
            cardUtils: { blobToDataUrl: async () => 'data:image/png;base64,QQ==' },
            RPHubImageGeneration: { sanitizeError: e => String(e?.message || e) },
            AbortController, URL, console, String, Boolean, Number, RegExp
        };
        vm.runInNewContext(slice + '\nthis.runReq = handleWorkshopImageRequest;', sandbox);
        await sandbox.runReq({ data: { requestId: 'req-1', tag: 'cat' }, origin: 'https://app.example', source: { postMessage: p => replies.push(p) } });
        return replies[0];
    };

    const signedUrl = 'https://cdn.example.com/pics/cat.png?Expires=999999&Signature=supersecretvalue123#frag-secret';
    for (const [providerId, driverId, baseUrl] of [
        ['sta1n-ai', 'openai-images', 'https://sta1n.ai/v1'],
        ['aihubmix', 'aihubmix', 'https://aihubmix.com/ai/v1']
    ]) {
        const service = generationApi.createImageGenerationService({
            drivers: window.RPHubImageDrivers,
            providers: { imageProviders: { [providerId]: { id: providerId, driver: driverId, baseUrl, key: 'test-api-key' } } },
            assets: null,
            fetchImpl: async url => {
                if (String(url).includes('/images/generations')) {
                    return { ok: true, status: 200, json: async () => ({ data: [{ url: signedUrl }] }) };
                }
                throw new TypeError('Failed to fetch (CORS)');
            }
        });
        const record = await service.generate({ providerId, model: 'gpt-image-1', prompt: 'cat', purpose: 'avatar', persistAsset: false });
        assert.equal(record.status, 'done');
        assert.equal(record.imageUrlStripped, true);
        assert.ok(!record.blob);
        assert.ok(!JSON.stringify(record).includes('supersecretvalue123'), 'record must not leak signature');
        assert.ok(!JSON.stringify(record).includes('frag-secret'), 'record must not leak hash');
        const reply = await runWorkshop(record);
        assert.equal(reply.status, 'failed', `${driverId} stripped signed fallback must fail workshop`);
    }

    const publicDefaultPortUrl = 'https://cdn.example.com:443/pics/cat.png';
    for (const [providerId, driverId, baseUrl] of [
        ['sta1n-ai', 'openai-images', 'https://sta1n.ai/v1'],
        ['aihubmix', 'aihubmix', 'https://aihubmix.com/ai/v1']
    ]) {
        const service = generationApi.createImageGenerationService({
            drivers: window.RPHubImageDrivers,
            providers: { imageProviders: { [providerId]: { id: providerId, driver: driverId, baseUrl, key: 'test-api-key' } } },
            assets: null,
            fetchImpl: async url => {
                if (String(url).includes('/images/generations')) {
                    return { ok: true, status: 200, json: async () => ({ data: [{ url: publicDefaultPortUrl }] }) };
                }
                throw new TypeError('Failed to fetch (CORS)');
            }
        });
        const record = await service.generate({ providerId, model: 'gpt-image-1', prompt: 'cat', purpose: 'avatar', persistAsset: false });
        assert.equal(record.status, 'done');
        assert.equal(Boolean(record.imageUrlStripped), false, `${driverId} public :443 URL must not be flagged stripped`);
        assert.equal(record.imageUrl, 'https://cdn.example.com/pics/cat.png');
        const reply = await runWorkshop(record);
        assert.equal(reply.status, 'done', `${driverId} public :443 URL fallback must succeed in workshop`);
        assert.equal(reply.imageUrl, 'https://cdn.example.com/pics/cat.png');
    }
});

test('api-utils nativeFetch uses 240s connectTimeout on iOS and 30s connectTimeout on Android', async () => {
    const apiUtilsSource = readFileSync(new URL('../assets/js/api-utils.js', import.meta.url), 'utf8');
    const runPlatform = async (platform) => {
        const nativeRequests = [];
        const sandbox = {
            URL,
            Headers,
            Response,
            TextEncoder,
            TextDecoder,
            Uint8Array,
            ArrayBuffer,
            atob,
            localStorage: { getItem: () => null, setItem: () => {} },
            fetch: async () => { throw new TypeError('Failed to fetch'); },
            window: {
                location: { href: 'https://localhost/', origin: 'https://localhost' },
                RPHubUtils: {
                    extractApiErrorMessage: () => '',
                    formatApiErrorMessage: e => String(e),
                    getApiUsagePayload: () => null
                },
                RPHubCardUtils: {
                    extractNativeReasoning: () => '',
                    isNativeReasoningPart: () => false
                },
                Capacitor: {
                    isNativePlatform: () => true,
                    getPlatform: () => platform,
                    Plugins: {
                        CapacitorHttp: {
                            request: async (opts) => {
                                nativeRequests.push(opts);
                                if (opts.method === 'OPTIONS') {
                                    return { status: 405, headers: {}, data: '' };
                                }
                                return { status: 200, headers: { 'content-type': 'application/json' }, data: { ok: true } };
                            }
                        }
                    }
                }
            }
        };
        vm.runInNewContext(apiUtilsSource, sandbox, { filename: 'api-utils.js' });
        const res = await sandbox.window.RPHubApiClient.fetchWithNativeFallback('https://api.example.com/v1/images/generations', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'gpt-image-1', prompt: 'cat' })
        });
        assert.equal(res.status, 200);
        return nativeRequests.find(req => req.method === 'POST');
    };

    const iosReq = await runPlatform('ios');
    assert.equal(iosReq.connectTimeout, 240000);
    assert.equal(iosReq.readTimeout, 240000);

    const androidReq = await runPlatform('android');
    assert.equal(androidReq.connectTimeout, 30000);
    assert.equal(androidReq.readTimeout, 240000);
});

test('image-generation service forwards top-level resolution and moderation only when defined', async () => {
    const received = [];
    const stubDriver = {
        id: 'stub-openai',
        async generate(payload) {
            received.push({
                hasResolution: Object.prototype.hasOwnProperty.call(payload, 'resolution'),
                resolution: payload.resolution,
                hasModeration: Object.prototype.hasOwnProperty.call(payload, 'moderation'),
                moderation: payload.moderation
            });
            return { status: 'done', blob: new Blob(['img'], { type: 'image/png' }), mimeType: 'image/png' };
        }
    };
    const service = generationApi.createImageGenerationService({
        drivers: { 'stub-openai': stubDriver },
        providers: {
            imageProviders: {
                'sta1n-ai': { id: 'sta1n-ai', driver: 'stub-openai', baseUrl: 'https://cdn.sta1n.cn/v1' }
            }
        },
        assets: null
    });

    await service.generate({
        providerId: 'sta1n-ai',
        model: 'gpt-image-1.5',
        prompt: 'cat',
        resolution: '4k',
        moderation: 'low',
        persistAsset: false
    });
    assert.deepEqual(received[0], {
        hasResolution: true,
        resolution: '4k',
        hasModeration: true,
        moderation: 'low'
    });

    await service.generate({
        providerId: 'sta1n-ai',
        model: 'gpt-image-1.5',
        prompt: 'dog',
        persistAsset: false
    });
    assert.deepEqual(received[1], {
        hasResolution: false,
        resolution: undefined,
        hasModeration: false,
        moderation: undefined
    });
});

test('index.html and app.js show DALL-E 1024x1024 fallback hint when size is auto', () => {
    const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const appJs = readFileSync(new URL('../assets/js/app.js', import.meta.url), 'utf8');

    assert.match(appJs, /const\s+DALLE_IMAGE_MODEL_RE\s*=/);
    assert.match(appJs, /const\s+isDalleImageModel\s*=\s*computed\(/);
    assert.match(appJs, /\bisDalleImageModel,\s*isFixedSizeImageModel,\s*isImageResolutionDisabled\b/);

    const reMatch = appJs.match(/const\s+DALLE_IMAGE_MODEL_RE\s*=\s*(\/[^;]+\/[a-z]*);/);
    assert.ok(reMatch, 'DALLE_IMAGE_MODEL_RE definition should exist in app.js');
    const dalleRe = new Function(`return ${reMatch[1]};`)();
    assert.equal(dalleRe.test('dall-e-2'), true);
    assert.equal(dalleRe.test('dall-e-3'), true);
    assert.equal(dalleRe.test('openai/dall-e-3'), true);
    assert.equal(dalleRe.test('gpt-image-1'), false);
    assert.equal(dalleRe.test('gpt-image-1.5'), false);
    assert.equal(dalleRe.test('flux-pro'), false);

    assert.ok(
        indexHtml.includes(`v-if="activeImageProviderConfig.size === 'auto' && isDalleImageModel"`),
        'index.html should branch auto resolution hint for DALL-E models'
    );
    const dalleHintMatch = indexHtml.match(/<p\s+v-if="activeImageProviderConfig\.size === 'auto' && isDalleImageModel"[^>]*>([^<]+)<\/p>/);
    assert.ok(dalleHintMatch, 'DALL-E auto hint paragraph should exist');
    assert.ok(dalleHintMatch[1].includes('不支持自动比例'), 'DALL-E auto hint should state auto ratio is unsupported');
    assert.ok(dalleHintMatch[1].includes('1024×1024'), 'DALL-E auto hint should mention 1024×1024');
    assert.ok(!dalleHintMatch[1].includes('由服务端'), 'DALL-E auto hint must not claim server decides resolution');
});
