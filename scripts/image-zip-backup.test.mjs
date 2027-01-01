import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const zipApi = require('../assets/js/image-zip.js');
const assetsApi = require('../assets/js/image-assets.js');
const providers = require('../assets/js/image-providers.js');

globalThis.window = globalThis.window || {};
globalThis.RPHubImageZip = zipApi;
window.RPHubImageZip = zipApi;
window.RPHubImageAssets = assetsApi;
window.RPHubImageProviders = providers;

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 9, 8]);
const WEBP_BYTES = new Uint8Array([
    ...Buffer.from('RIFF'), 24, 0, 0, 0, ...Buffer.from('WEBP'), 1, 2, 3, 4
]);

const makeMemoryAdapter = () => {
    const memory = new Map();
    return {
        memory,
        get: k => memory.get(k),
        set: (k, v) => { memory.set(k, v); },
        delete: k => { memory.delete(k); },
        keys: () => [...memory.keys()]
    };
};

// Build a single-entry ZIP with arbitrary method/flags for testing DEFLATE and traversal names.
const buildRawZipEntry = (name, rawBytes, compressedBytes, method, crcOverride = null) => {
    const nameBytes = new TextEncoder().encode(name);
    const crc = crcOverride ?? zipApi.crc32(rawBytes);
    const out = new Uint8Array(30 + nameBytes.length + compressedBytes.length + 46 + nameBytes.length + 22);
    const v = new DataView(out.buffer);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(4, 20, true);
    v.setUint16(6, 0x0800, true);
    v.setUint16(8, method, true);
    v.setUint32(14, crc, true);
    v.setUint32(18, compressedBytes.length, true);
    v.setUint32(22, rawBytes.length, true);
    v.setUint16(26, nameBytes.length, true);
    out.set(nameBytes, 30);
    const compStart = 30 + nameBytes.length;
    out.set(compressedBytes, compStart);

    const cdStart = compStart + compressedBytes.length;
    v.setUint32(cdStart, 0x02014b50, true);
    v.setUint16(cdStart + 4, 20, true);
    v.setUint16(cdStart + 6, 20, true);
    v.setUint16(cdStart + 8, 0x0800, true);
    v.setUint16(cdStart + 10, method, true);
    v.setUint32(cdStart + 16, crc, true);
    v.setUint32(cdStart + 20, compressedBytes.length, true);
    v.setUint32(cdStart + 24, rawBytes.length, true);
    v.setUint16(cdStart + 28, nameBytes.length, true);
    v.setUint32(cdStart + 42, 0, true);
    out.set(nameBytes, cdStart + 46);

    const end = cdStart + 46 + nameBytes.length;
    v.setUint32(end, 0x06054b50, true);
    v.setUint16(end + 8, 1, true);
    v.setUint16(end + 10, 1, true);
    v.setUint32(end + 12, 46 + nameBytes.length, true);
    v.setUint32(end + 16, cdStart, true);
    return out;
};

test('image-zip: STORE write/read roundtrip and CRC32 verification', async () => {
    const created = await zipApi.createZip([
        { name: 'backup.json', data: JSON.stringify({ hello: '世界' }) },
        { name: 'assets/a.png', data: PNG_BYTES }
    ]);
    assert.equal(zipApi.crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
    const files = await zipApi.readZip(created);
    assert.equal(files.length, 2);
    assert.equal(files[0].name, 'backup.json');
    assert.deepEqual(JSON.parse(files[0].text()), { hello: '世界' });
    assert.deepEqual(files[1].data, PNG_BYTES);
    assert.equal(files[1].method, 0);
    assert.equal(files[1].size, PNG_BYTES.length);

    // Flip one byte in file data -> CRC mismatch must be caught.
    const corrupted = new Uint8Array(created);
    const localNameLen = created[26] | (created[27] << 8);
    corrupted[30 + localNameLen] ^= 0xff;
    await assert.rejects(() => zipApi.readZip(corrupted), /CRC32 校验失败/);
});

test('image-zip: DEFLATE entries inflate via native DecompressionStream', async () => {
    const payload = new TextEncoder().encode('deflate-raw payload '.repeat(200));
    const compressed = new Uint8Array(deflateRawSync(payload));
    const rawZip = buildRawZipEntry('assets/deflated.png', payload, compressed, 8);
    const files = await zipApi.readZip(rawZip);
    assert.equal(files.length, 1);
    assert.equal(files[0].method, 8);
    assert.deepEqual(files[0].data, payload);
});

test('image-zip: path traversal, absolute paths and size limits are rejected', async () => {
    for (const badName of ['../evil.png', 'a/../../evil.png', '/etc/passwd', 'C:\\evil.png', 'assets//x.png']) {
        await assert.rejects(() => zipApi.createZip([{ name: badName, data: new Uint8Array([1]) }]));
        const raw = buildRawZipEntry(badName, new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]), 0);
        await assert.rejects(() => zipApi.readZip(raw), /路径|穿越/);
    }

    await assert.rejects(
        () => zipApi.createZip([{ name: 'a', data: new Uint8Array(2) }, { name: 'a', data: new Uint8Array(2) }]),
        /重复文件名/
    );
    const big = new Uint8Array(1024);
    const bigZip = await zipApi.createZip([{ name: 'big.bin', data: big }]);
    await assert.rejects(() => zipApi.readZip(bigZip, { maxFileSize: 512 }), /单文件大小超出上限/);
    const doubleZip = await awaitZipPair(bigZip);
    await assert.rejects(
        () => zipApi.readZip(doubleZip, { maxTotalSize: 1500 }),
        /总解压体积超出安全上限/
    );
    const many = await zipApi.createZip([
        { name: '1', data: new Uint8Array(1) }, { name: '2', data: new Uint8Array(1) },
        { name: '3', data: new Uint8Array(1) }
    ]);
    await assert.rejects(() => zipApi.readZip(many, { maxFiles: 2 }), /文件数量超出上限/);

    // DEFLATE bomb: tiny compressed stream expands beyond maxFileSize.
    const bombRaw = new Uint8Array(4 * 1024 * 1024);
    const bombComp = new Uint8Array(deflateRawSync(bombRaw));
    const bombZip = buildRawZipEntry('bomb.bin', bombRaw, bombComp, 8);
    await assert.rejects(
        () => zipApi.readZip(bombZip, { maxFileSize: 64 * 1024, maxTotalSize: 128 * 1024 }),
        /超出安全上限|超出上限|大小/
    );
});

async function awaitZipPair(singleZip) {
    // Duplicate the single entry bytes to exceed total size limit while keeping each under per-file cap.
    const files = await zipApi.readZip(singleZip);
    return zipApi.createZip([
        { name: 'a.bin', data: files[0].data },
        { name: 'b.bin', data: files[0].data }
    ]);
}

test('image-assets: getStats, exportAsset, and deduplicated importAsset', async () => {
    const adapter = makeMemoryAdapter();
    const store = assetsApi.createAssetStore({ storageAdapter: adapter });
    assert.deepEqual(await store.getStats(), { count: 0, totalBytes: 0 });
    await store.saveBlob(new Blob([PNG_BYTES], { type: 'image/png' }), { assetId: 'img_keep' });
    await store.saveBlob(new Blob([JPEG_BYTES], { type: 'image/jpeg' }), { assetId: 'img_orphan' });
    const stats = await store.getStats();
    assert.equal(stats.count, 2);
    assert.equal(stats.totalBytes, PNG_BYTES.length + JPEG_BYTES.length);

    const exported = await store.exportAsset('img_keep');
    assert.equal(exported.assetId, 'img_keep');
    assert.equal(exported.mimeType, 'image/png');

    // Existing assetId is kept (not overwritten) unless overwrite=true.
    const first = await store.importAsset('img_keep', new Blob([JPEG_BYTES], { type: 'image/jpeg' }));
    assert.equal(first.imported, false);
    assert.equal(first.skipped, true);
    const still = await store.getAsset('img_keep');
    assert.equal(still.byteLength, PNG_BYTES.length);

    const added = await store.importAsset('img_new', exported.blob, { mimeType: exported.mimeType });
    assert.equal(added.imported, true);
    assert.equal((await store.getStats()).count, 3);
});

const loadCloudBackup = (overrides = {}) => {
    const localCode = readFileSync(new URL('../assets/js/local-backup.js', import.meta.url), 'utf8');
    const code = readFileSync(new URL('../assets/js/cloud-backup.js', import.meta.url), 'utf8');
    let reloads = 0;
    let generatedUuid = 0;
    let customId = 0;
    const sandbox = {
        console,
        URL, URLSearchParams, JSON, Object, Array, String, Number, Boolean, RegExp, Set, Map, Promise, Date,
        Math, Error, TextDecoder, TextEncoder, Uint8Array, ArrayBuffer, DataView, DecompressionStream,
        Blob, globalThis: null,
        crypto: globalThis.crypto,
        document: { querySelector: () => null },
        Vue: { reactive: obj => obj },
        location: { reload: () => { reloads++; } },
        window: {
            RPHubStoryBranches: {
                getStorySessionOwnerId: id => String(id || '').split(/__branch__|__session__/)[0],
                getStoryBranchScopeId: (uuid, bid) => (!bid || bid === 'main' ? uuid : `${uuid}__branch__${bid}`),
                getStorySessionScopeId: (uuid, sid) => (!sid || sid === 'main' ? uuid : `${uuid}__session__${sid}`)
            },
            RPHubUtils: { generateUUID: () => `generated-uuid-${++generatedUuid}` },
            RPHubImageZip: zipApi,
            RPHubImageAssets: assetsApi,
            RPHubImageProviders: {
                ...providers,
                createCustomProviderId: () => `custom-remapped-${++customId}`
            },
            RPHubCardUtils: { downloadBlob: () => {} },
            ...overrides.window
        },
        ...overrides.sandbox
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(localCode, sandbox);
    vm.runInNewContext(code, sandbox);
    return {
        sandbox,
        api: sandbox.window.RPHubCloudBackup,
        localApi: sandbox.window.RPHubLocalBackup,
        getReloads: () => reloads
    };
};

const makeStoredDb = (stored) => {
    const committed = [];
    const scoped = new Map(Object.entries(stored).filter(([k]) => /^(chat|branches|sessions)_/.test(k)));
    return {
        committed,
        scoped,
        getMainDb: () => ({}),
        getLegacyDb: () => null,
        getStorageLogicalKey: k => String(k).replace(/^rphub_/, ''),
        readStorageKeys: async () => [...scoped.keys()].map(k => `rphub_${k}`),
        getStoredValue: async name => stored[name],
        getScopedStoredValue: async (name, id) => scoped.get(`${name}_${id}`) ?? stored[`${name}_${id}`],
        commitBackup: async (map) => {
            committed.push(new Map(map));
            for (const [k, v] of map) stored[k] = v;
        },
        setWritesPaused: () => {}
    };
};

const baseStored = () => ({
    characters: [],
    settings: {
        imageGenKey: 'local-device-key',
        apiUrl: 'https://chat.local/v1',
        apiKey: 'chat-secret-key',
        imageProviderId: 'sta1n-nai',
        imageProviderVersion: 1,
        imageProviders: {
            'sta1n-nai': { id: 'sta1n-nai', driver: 'sta1n-nai', baseUrl: 'https://nai.sta1n.cn', model: 'local-model' },
            'custom-shared': { id: 'custom-shared', driver: 'openai-images', baseUrl: 'https://local.example/v1' }
        }
    },
    image_provider_keys: { 'sta1n-nai': 'local-stored-secret-key' },
    presets: [], regex: [], global_regex: [], worldinfo: [], global_worldinfo: [],
    global_ui_templates: [], user_profiles: [], user: {}, memory_settings: {}, worldinfo_settings: {},
    active_tools: [], active_profile_id: ''
});

test('full ZIP backup: export redacts secrets, restores blobs on a fresh device, dedups assetIds', async () => {
    const store = assetsApi.createAssetStore({ storageAdapter: makeMemoryAdapter() });
    await store.saveBlob(new Blob([PNG_BYTES], { type: 'image/png' }), { assetId: 'img_shared' });
    await store.saveBlob(new Blob([JPEG_BYTES], { type: 'image/jpeg' }), { assetId: 'img_second' });
    await store.saveBlob(new Blob([WEBP_BYTES], { type: 'image/webp' }), { assetId: 'img_unreferenced' });

    const stored = baseStored();
    stored.characters = [{ uuid: 'card-1', name: '导出角色' }];
    stored.settings.imageGenKey = 'export-should-not-leak';
    stored.settings.imageProviders['custom-shared'] = {
        id: 'custom-shared', driver: 'openai-images', baseUrl: 'https://source.example/v1',
        key: 'provider-secret-key', params: { endpointOverride: 'https://source.example/gen?token=override-secret' }
    };
    stored['chat_card-1'] = [
        { role: 'user', content: '看', generatedImages: [{ tag: 'a', assetId: 'img_shared', status: 'done', imageUrl: 'https://nai.sta1n.cn/api/jobs/j1/content?token=secret' }] },
        { role: 'assistant', content: '再看', generatedImages: [{ tag: 'b', assetId: 'img_shared', status: 'done' }, { tag: 'c', assetId: 'img_second', status: 'done' }] }
    ];
    const db = makeStoredDb(stored);
    const windowExtra = { RPHubStorage: db, rebindTavernBooks: async () => {} };
    const srcBundle = loadCloudBackup({ window: windowExtra });

    const built = await srcBundle.api.buildZipBackup({ assetStore: store });
    assert.equal(built.assetCount, 2, 'only referenced assetIds are packed and deduplicated');
    assert.ok(!built.filename.endsWith('.json') && built.filename.endsWith('.zip'));
    const zipTextBytes = new TextDecoder().decode(await built.blob.arrayBuffer());
    assert.ok(!zipTextBytes.includes('export-should-not-leak'));
    assert.ok(!zipTextBytes.includes('provider-secret-key'));
    assert.ok(!zipTextBytes.includes('override-secret'));
    assert.ok(!zipTextBytes.includes('token=secret'));
    assert.ok(!zipTextBytes.includes('local-stored-secret-key'));

    // Inspect on the source side (without importing) verifies contents.
    const inspected = await srcBundle.api.inspectZipBackup(await built.blob.arrayBuffer());
    assert.equal(inspected.assets.length, 2);
    assert.deepEqual(Array.from(inspected.missingAssetIds), []);

    // Fresh target device (no keys, one existing ID with different bytes that must be preserved).
    const targetStore = assetsApi.createAssetStore({ storageAdapter: makeMemoryAdapter() });
    const sentinelBytes = new Uint8Array([9, 9, 9, 9]);
    await targetStore.saveBlob(new Blob([sentinelBytes], { type: 'image/png' }), { assetId: 'img_shared' });
    const targetStored = baseStored();
    const targetDb = makeStoredDb(targetStored);
    const targetBundle = loadCloudBackup({
        window: { RPHubStorage: targetDb, rebindTavernBooks: async () => {} }
    });
    let downloaded = null;
    targetBundle.sandbox.window.RPHubCardUtils.downloadBlob = blob => { downloaded = blob; };
    const ui = targetBundle.api.useBackup({
        saveAll: async () => {},
        toast: () => {},
        assetStore: targetStore
    });

    // Export through UI as well.
    await ui.exportFullBackup();
    assert.ok(downloaded, 'exportFullBackup downloads a ZIP via CardUtils');
    assert.ok(downloaded.type.includes('zip'));

    const file = new File([await built.blob.arrayBuffer()], 'backup-full.zip', { type: 'application/zip' });
    await ui.openBackup('local');
    await ui.previewBackup(file);
    assert.equal(ui.backup.error, '', 'ZIP preview error: ' + ui.backup.error);
    assert.equal(ui.backup.preview.isZip, true);
    assert.equal(ui.backup.preview.assetCount, 2);
    assert.equal(ui.backup.preview.count, 1);

    // Import with includeConfig = true: settings restored, keys NEVER overwritten, custom-* origin mismatch remapped.
    ui.backup.includeConfig = true;
    await ui.importBackup();
    assert.equal(ui.backup.error, '', 'ZIP import error: ' + ui.backup.error);
    assert.equal(targetBundle.getReloads(), 1);

    // Existing assetId img_shared untouched; incoming conflicting image imported under a fresh assetId; img_second imported.
    const sharedAfter = await targetStore.getAsset('img_shared');
    assert.deepEqual(new Uint8Array(await sharedAfter.blob.arrayBuffer()), sentinelBytes);
    const secondAfter = await targetStore.getAsset('img_second');
    assert.ok(secondAfter, 'missing image blob imported into IndexedDB');
    assert.equal(secondAfter.mimeType, 'image/jpeg');
    assert.deepEqual(new Uint8Array(await secondAfter.blob.arrayBuffer()), JPEG_BYTES);
    assert.deepEqual(await targetStore.getStats().then(s => [s.count]), [3]);
    // References in imported chats must point to the new assetId, not the local sentinel's img_shared.
    const importedChatValues = targetDb.committed.flatMap(m => [...m.entries()]).filter(([k]) => k.startsWith('chat_')).map(([, v]) => v).at(-1);
    const refsInImported = JSON.stringify(importedChatValues);
    assert.ok(!refsInImported.includes('"img_shared"'), 'conflicting assetId reference remapped');
    assert.ok(refsInImported.includes('"img_second"'));

    // Snapshot preferences applied, local secrets preserved, custom provider remapped (source origin differs from local).
    const restoredSettings = targetStored.settings;
    assert.equal(restoredSettings.imageGenKey, 'local-device-key'); // local imageGenKey preserved, never written from backup
    assert.ok(restoredSettings.imageProviderId === 'sta1n-nai' || targetStored.settings.imageProviders);
    assert.ok(targetDb.committed.every(map => !map.has('image_provider_keys')));
    assert.deepEqual(targetStored.image_provider_keys, { 'sta1n-nai': 'local-stored-secret-key' });
    const customKeys = Object.keys(restoredSettings.imageProviders).filter(k => k.startsWith('custom-remapped-'));
    assert.equal(customKeys.length, 1, 'custom-shared from unfamiliar origin remapped to new ID');
    assert.equal(restoredSettings.imageProviders[customKeys[0]].key, undefined);
});

test('ZIP import rejects tampered image hash and non-image payload', async () => {
    const badEntry = new TextEncoder().encode('this is not a png at all');
    const manifest = {
        format: 'rp-hub-local-backup', version: 1, createdAt: new Date().toISOString(),
        items: [], config: null,
        mediaBundle: { embedded: true, assets: [{ assetId: 'x', path: 'assets/x.png', mimeType: 'image/png', size: badEntry.length }] }
    };
    // Without config, items empty -> make a minimal valid item via config object.
    manifest.items = [{ card: { uuid: 'c1', name: 'C' }, entries: [] }];
    delete manifest.config;
    const zipBytes = await zipApi.createZip([
        { name: 'backup.json', data: JSON.stringify(manifest) },
        { name: 'assets/x.png', data: badEntry }
    ]);
    const { api } = loadCloudBackup();
    await assert.rejects(() => api.inspectZipBackup(zipBytes), /类型不符/);
});

test('orphan cleanup protects chats across all sessions and branches (plus live refs)', async () => {
    const store = assetsApi.createAssetStore({ storageAdapter: makeMemoryAdapter() });
    for (const id of ['img_main', 'img_sess2', 'img_branch_a', 'img_branch_b', 'img_orphan_1', 'img_orphan_2']) {
        await store.saveBlob(new Blob([PNG_BYTES], { type: 'image/png' }), { assetId: id });
    }
    const scopedEntries = {
        chat_char1: [{ generatedImages: [{ assetId: 'img_main' }] }],
        // Session 2 branch B -> scope char1__session__s2__branch__b
        'branches_char1__session__s2': { version: 1, branches: [{ id: 'main' }, { id: 'b' }, { id: 'c' }] },
        'chat_char1__session__s2__branch__b': [{ generatedImages: [{ assetId: 'img_branch_b' }] }],
        // Orphan branch chat not even listed in branches metadata (raw key scan must still catch it)
        'chat_char1__branch__branch_a_unlisted': [{ generatedImages: [{ assetId: 'img_branch_a' }] }],
        // Session 2 main branch
        'chat_char1__session__s2': [{ generatedImages: [{ assetId: 'img_sess2' }] }]
    };
    const stored = { characters: [{ uuid: 'char1', name: 'C' }] };
    const db = makeStoredDb(stored);
    for (const [k, v] of Object.entries(scopedEntries)) db.scoped.set(k, v);

    const { api } = loadCloudBackup({ window: { RPHubStorage: db } });
    const plan = await api.planOrphanCleanup({ assetStore: store, db, graceMs: 0 });
    assert.deepEqual(Array.from(plan.orphanIds).sort(), ['img_orphan_1', 'img_orphan_2']);
    assert.equal(plan.orphanBytes, PNG_BYTES.length * 2);

    // Live in-memory ref protects one more asset.
    const planWithLive = await api.planOrphanCleanup({
        assetStore: store, db, graceMs: 0, live: { currentChat: [{ generatedImages: [{ assetId: 'img_orphan_1' }] }] }
    });
    assert.deepEqual(Array.from(planWithLive.orphanIds), ['img_orphan_2']);

    const result = await api.executeOrphanCleanup({ assetStore: store, db, graceMs: 0, expectedIds: plan.orphanIds });
    assert.equal(result.deleted, 2);
    assert.equal(result.freedBytes, PNG_BYTES.length * 2);
    const remaining = await store.listAssetIds();
    assert.ok(remaining.includes('img_branch_a') && remaining.includes('img_branch_b') && remaining.includes('img_sess2'));
    assert.ok(!remaining.includes('img_orphan_1') && !remaining.includes('img_orphan_2'));
});

test('index.html and app.js wire image-zip, ZIP export/import and image cache row', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const appJs = readFileSync(new URL('../assets/js/app.js', import.meta.url), 'utf8');
    const idxAssets = html.indexOf("'image-assets'");
    const idxZip = html.indexOf("'image-zip'");
    const idxApp = html.indexOf("'app'");
    assert.ok(idxAssets !== -1 && idxZip > idxAssets && idxApp > idxZip, 'image-zip loaded after image-assets before app');
    assert.match(html, /@click="exportFullBackup"[^>]*>导出完整备份（ZIP/);
    assert.ok(html.includes('accept=".json,.zip'));
    assert.ok(html.includes('图片缓存'));
    assert.ok(html.includes('清理未引用图片'));
    assert.ok(html.includes('cleanupOrphanImageCache'));
    assert.ok(appJs.includes('imageCacheStats'));
    assert.ok(appJs.includes('assetStore: imageAssetStore'));
    assert.doesNotThrow(() => new vm.Script(appJs));
    assert.doesNotThrow(() => new vm.Script(readFileSync(new URL('../assets/js/local-backup.js', import.meta.url), 'utf8')));
    assert.doesNotThrow(() => new vm.Script(readFileSync(new URL('../assets/js/cloud-backup.js', import.meta.url), 'utf8')));
});

test('ZIP serialization sanitizer strips URL fragments and nested credential URLs (readCloud untouched)', async () => {
    const store = assetsApi.createAssetStore({ storageAdapter: makeMemoryAdapter() });
    await store.saveBlob(new Blob([PNG_BYTES], { type: 'image/png' }), { assetId: 'img_avatar_1' });
    const stored = baseStored();
    stored.characters = [{
        uuid: 'card-z', name: 'Z', avatar: 'https://img.example.com/a.png?token=abc123#frag',
        extensions: {
            avatar: 'https://cdn.example.com/avatar.png?api_key=supersecret#section',
            portrait: 'https://cdn.example.com/portrait.png#frag-only',
            nested: { bannerImage: 'https://cdn.example.com/b.png?token=tok&size=2#frag2' }
        }
    }];
    stored.settings.imageProviders['custom-shared'] = {
        id: 'custom-shared', driver: 'openai-images', baseUrl: 'https://source.example/v1#frag-secret',
        params: { endpointOverride: 'https://source.example/gen#override-frag' }
    };
    stored['chat_card-z'] = [{
        role: 'assistant', content: 'hi',
        generatedImages: [{ tag: 'x', assetId: 'img_avatar_1', status: 'done', imageUrl: 'https://cdn.example.com/x.png?token=q#frag' }]
    }];
    const db = makeStoredDb(stored);
    const { api } = loadCloudBackup({ window: { RPHubStorage: db, rebindTavernBooks: async () => {} } });
    const built = await api.buildZipBackup({ assetStore: store });
    const text = new TextDecoder().decode(await built.blob.arrayBuffer());
    assert.ok(!text.includes('abc123'), 'top-level avatar token stripped');
    assert.ok(!text.includes('supersecret'), 'nested extensions.avatar key stripped');
    assert.ok(!text.includes('frag-secret'), 'baseUrl fragment stripped');
    assert.ok(!text.includes('override-frag'), 'endpointOverride fragment stripped');
    assert.ok(!text.includes('frag2') && !text.includes('tok'));
    const files = await zipApi.readZip(await built.blob.arrayBuffer());
    const json = JSON.parse(files.find(f => f.name === 'backup.json').text());
    assert.equal(json.items[0].card.extensions.avatar, '', 'credentialed query URL dropped safely');
    assert.equal(json.items[0].card.extensions.portrait, 'https://cdn.example.com/portrait.png');
});

test('ZIP export/import magic consistency: GIF allowed, BMP rejected on export, magic mismatch rejected on import', async () => {
    const GIF_BYTES = new TextEncoder().encode('GIF89aGIF89a');
    const BMP_BYTES = new Uint8Array([0x42, 0x4d, 58, 0, 0, 0, 0, 0, 40, 0, 0, 0]);
    const store = assetsApi.createAssetStore({ storageAdapter: makeMemoryAdapter() });
    // record mimeType says png, actual bytes are JPEG -> must be exported with .jpg and image/jpeg
    await store.saveBlob(new Blob([JPEG_BYTES], { type: 'image/jpeg' }), { assetId: 'img_mislabel', mimeType: 'image/png' });
    await store.saveBlob(new Blob([GIF_BYTES], { type: 'image/gif' }), { assetId: 'img_gif' });
    const stored = baseStored();
    stored.characters = [{ uuid: 'c-magic', name: 'M' }];
    stored['chat_c-magic'] = [{ role: 'user', content: '', generatedImages: [{ assetId: 'img_mislabel' }, { assetId: 'img_gif' }] }];
    const db = makeStoredDb(stored);
    const { api } = loadCloudBackup({ window: { RPHubStorage: db, rebindTavernBooks: async () => {} } });
    const built = await api.buildZipBackup({ assetStore: store });
    assert.equal(built.assetCount, 2);
    const inspected = await api.inspectZipBackup(await built.blob.arrayBuffer());
    const byId = new Map(inspected.assets.map(a => [a.assetId, a]));
    assert.equal(byId.get('img_mislabel').mimeType, 'image/jpeg');
    assert.equal(byId.get('img_gif').mimeType, 'image/gif');

    // BMP asset must be rejected explicitly rather than exported as fake PNG.
    await store.saveBlob(new Blob([BMP_BYTES], { type: 'image/bmp' }), { assetId: 'img_bmp' });
    stored['chat_c-magic'].push({ role: 'user', content: '', generatedImages: [{ assetId: 'img_bmp' }] });
    await assert.rejects(() => api.buildZipBackup({ assetStore: store }), /格式不受支持|格式/);
});

test('inspectZipBackup enforces manifest 1:1 match and SHA-256 integrity (tampered bytes with valid magic)', async () => {
    const sha256 = async (bytes) => Buffer.from(await globalThis.crypto.subtle.digest('SHA-256', bytes)).toString('hex');
    const good = new Uint8Array(PNG_BYTES);
    const baseManifest = async (assets) => ({
        format: 'rp-hub-local-backup', version: 1, createdAt: new Date().toISOString(),
        items: [{ card: { uuid: 'c1', name: 'C' }, entries: [] }],
        mediaBundle: { embedded: true, format: 'zip', assetCount: assets.length, assets }
    });
    const makeZip = async (manifest, entries) => zipApi.createZip([
        { name: 'backup.json', data: JSON.stringify(manifest) }, ...entries
    ]);
    const { api } = loadCloudBackup();

    // Missing mediaBundle manifest entirely -> reject
    const noManifest = { format: 'rp-hub-local-backup', version: 1, items: [{ card: { uuid: 'c1' }, entries: [] }] };
    await assert.rejects(async () => api.inspectZipBackup(await makeZip(noManifest, [{ name: 'assets/x.png', data: good }])), /清单/);

    const entryMeta = { assetId: 'x', path: 'assets/x.png', mimeType: 'image/png', size: good.length, sha256: await sha256(good) };
    // Extra asset in ZIP not listed in manifest
    const extraZip = await makeZip(await baseManifest([entryMeta]), [
        { name: 'assets/x.png', data: good }, { name: 'assets/y.png', data: good }
    ]);
    await assert.rejects(async () => api.inspectZipBackup(extraZip), /未在清单中登记/);
    // Manifest entry missing from ZIP
    const missingZip = await makeZip(await baseManifest([
        entryMeta, { assetId: 'y', path: 'assets/y.png', mimeType: 'image/png', size: good.length, sha256: await sha256(good) }
    ]), [{ name: 'assets/x.png', data: good }]);
    await assert.rejects(async () => api.inspectZipBackup(missingZip), /缺失/);
    // Missing sha256 -> reject
    const noHash = { ...entryMeta }; delete noHash.sha256;
    const noHashZip = await makeZip(await baseManifest([noHash]), [{ name: 'assets/x.png', data: good }]);
    await assert.rejects(async () => api.inspectZipBackup(noHashZip), /SHA-256/);
    // Invalid assetId in manifest
    const badIdZip = await makeZip(await baseManifest([{ ...entryMeta, assetId: '../bad' }]), [{ name: 'assets/x.png', data: good }]);
    await assert.rejects(async () => api.inspectZipBackup(badIdZip), /非法 assetId|路径不匹配/);

    // Tamper bytes while KEEPING valid PNG magic (and valid ZIP CRC32): must fail on SHA-256 specifically.
    const tampered = new Uint8Array(good);
    tampered[tampered.length - 1] ^= 0xff;
    const tamperedZip = await makeZip(await baseManifest([entryMeta]), [{ name: 'assets/x.png', data: tampered }]);
    await assert.rejects(() => api.inspectZipBackup(tamperedZip), /哈希校验失败/);
});

test('ZIP import rolls back newly written blobs when character transaction fails', async () => {
    const store = assetsApi.createAssetStore({ storageAdapter: makeMemoryAdapter() });
    await store.saveBlob(new Blob([PNG_BYTES], { type: 'image/png' }), { assetId: 'img_conflict' });
    const conflict = new Uint8Array(PNG_BYTES); conflict[9] = 77;
    await store.saveBlob(new Blob([conflict], { type: 'image/png' }), { assetId: 'img_fail_new' });

    // Source ZIP with two new assets
    const srcStore = assetsApi.createAssetStore({ storageAdapter: makeMemoryAdapter() });
    await srcStore.saveBlob(new Blob([PNG_BYTES], { type: 'image/png' }), { assetId: 'img_conflict' });
    await srcStore.saveBlob(new Blob([WEBP_BYTES], { type: 'image/webp' }), { assetId: 'img_fresh' });
    const storedSrc = baseStored();
    storedSrc.characters = [{ uuid: 'c-rb', name: 'RB' }];
    storedSrc['chat_c-rb'] = [{ role: 'user', content: 'x', generatedImages: [{ assetId: 'img_conflict' }, { assetId: 'img_fresh' }] }];
    const { api: srcApi } = loadCloudBackup({ window: { RPHubStorage: makeStoredDb(storedSrc), rebindTavernBooks: async () => {} } });
    const built = await srcApi.buildZipBackup({ assetStore: srcStore });

    // Target store: pre-existing conflict asset, fail commitBackup to force rollback.
    const targetStore = assetsApi.createAssetStore({ storageAdapter: makeMemoryAdapter() });
    await targetStore.saveBlob(new Blob([JPEG_BYTES], { type: 'image/jpeg' }), { assetId: 'img_conflict' });
    const targetStored = baseStored();
    const targetDb = makeStoredDb(targetStored);
    targetDb.commitBackup = async () => { throw new Error('模拟事务失败'); };
    const targetBundle = loadCloudBackup({ window: { RPHubStorage: targetDb, rebindTavernBooks: async () => {} } });
    const toasts = [];
    const ui = targetBundle.api.useBackup({ saveAll: async () => {}, toast: (msg, type) => toasts.push([msg, type]), assetStore: targetStore });
    await ui.openBackup('local');
    await ui.previewBackup(new File([await built.blob.arrayBuffer()], 'rb.zip', { type: 'application/zip' }));
    assert.equal(ui.backup.error, '');
    await ui.importBackup();
    assert.ok(ui.backup.error.includes('模拟事务失败'));
    assert.ok(toasts.some(([, t]) => t === 'error'), 'toast notified of error');
    assert.equal(targetBundle.getReloads(), 0);
    const ids = await targetStore.listAssetIds();
    assert.deepEqual(ids.sort(), ['img_conflict'], 'only the original pre-existing asset remains after rollback');
});

test('custom provider without local slot but residual key in key table is remapped to fresh keyless ID', async () => {
    const stored = baseStored();
    // Local imageProviders has NO custom-residual slot, but image_provider_keys has a leftover entry.
    stored.image_provider_keys = { ...stored.image_provider_keys, 'custom-residual': 'leftover-secret-key' };
    const srcSettings = baseStored().settings;
    srcSettings.imageProviders = {
        'custom-residual': { id: 'custom-residual', driver: 'openai-images', baseUrl: 'https://remote.example/v1' }
    };
    srcSettings.imageProviderId = 'custom-residual';
    srcSettings.imageProviderVersion = 1;
    const snap = {
        format: 'rp-hub-local-backup', version: 1, createdAt: new Date().toISOString(),
        items: [{ card: { uuid: 'c-prov', name: 'P' }, entries: [] }],
        config: {
            settings: srcSettings, active_tools: [], lists: [],
            presets: [], regex: [], global_regex: [], worldinfo: [], global_worldinfo: [], global_ui_templates: [], user_profiles: [],
            user: {}, memory_settings: {}, worldinfo_settings: {}
        }
    };
    const db = makeStoredDb(stored);
    const { api } = loadCloudBackup({ window: { RPHubStorage: db, rebindTavernBooks: async () => {} } });
    // Drive via ZIP-less JSON preview/import through useBackup with a custom provider snapshot
    const file = new File([JSON.stringify(snap)], 'p.json', { type: 'application/json' });
    const ui = api.useBackup({ saveAll: async () => {}, toast: () => {} });
    await ui.openBackup('local');
    await ui.previewBackup(file);
    assert.equal(ui.backup.error, '');
    ui.backup.includeConfig = true;
    await ui.importBackup();
    const providers = stored.settings.imageProviders;
    assert.equal(providers['custom-residual'], undefined, 'unconfirmed custom-* slot not reused under original ID');
    const remappedKey = stored.settings.imageProviderId;
    assert.ok(remappedKey.startsWith('custom-remapped-'), 'imageProviderId remapped to new custom ID');
    assert.equal(providers[remappedKey].key, undefined);
});

test('image-zip: rejects path aliases, mismatched local headers, ZIP64 extra fields and encrypted flags', async () => {
    for (const bad of ['./a.png', 'assets/./a.png', 'assets/../a.png', 'a\\b.png']) {
        await assert.rejects(() => zipApi.createZip([{ name: bad, data: new Uint8Array([1]) }]), /路径|别名/);
        await assert.rejects(() => zipApi.readZip(buildRawZipEntry(bad, new Uint8Array([1]), new Uint8Array([1]), 0)), /路径|别名|分隔符/);
    }

    // Local header CRC differs from central directory CRC -> cross-check rejects before decompression.
    const raw = buildRawZipEntry('a.png', PNG_BYTES, PNG_BYTES, 0);
    const view = new DataView(raw.buffer);
    view.setUint32(14, 0x12345678, true);
    await assert.rejects(() => zipApi.readZip(raw), /本地文件头与中央目录/);

    // Local header method mismatch
    const raw2 = buildRawZipEntry('a.png', PNG_BYTES, PNG_BYTES, 0);
    new DataView(raw2.buffer).setUint16(8, 8, true);
    await assert.rejects(() => zipApi.readZip(raw2), /本地文件头与中央目录/);

    // ZIP64 extra field (0x0001) on central directory
    const clean = buildRawZipEntry('a.png', PNG_BYTES, PNG_BYTES, 0);
    const cleanCd = 30 + 5 + PNG_BYTES.length;
    const eocdAt = cleanCd + 46 + 5 + 8;
    const out = new Uint8Array(clean.length + 8);
    out.set(clean.subarray(0, cleanCd + 46 + 5));
    out.set(clean.subarray(cleanCd + 46 + 5), eocdAt);
    const ov = new DataView(out.buffer);
    ov.setUint16(cleanCd + 30, 8, true);
    ov.setUint16(cleanCd + 46 + 5, 0x0001, true);
    ov.setUint16(cleanCd + 48 + 5, 4, true);
    ov.setUint32(eocdAt + 12, 46 + 5 + 8, true);
    ov.setUint32(eocdAt + 16, cleanCd, true);
    await assert.rejects(() => zipApi.readZip(out), /ZIP64/);

    // Encrypted flag (bit 0) in central directory
    const enc = buildRawZipEntry('a.png', PNG_BYTES, PNG_BYTES, 0);
    const ev = new DataView(enc.buffer);
    const cd = 30 + 5 + PNG_BYTES.length;
    ev.setUint16(cd + 8, 1, true);
    ev.setUint16(6, 1, true);
    await assert.rejects(() => zipApi.readZip(enc), /加密/);
});

test('image-zip: checks input size before allocating and bounds streaming DEFLATE output', async () => {
    let touched = false;
    const hugeFakeBlob = {
        size: 2 * 1024 * 1024 * 1024,
        arrayBuffer: async () => { touched = true; return new ArrayBuffer(8); }
    };
    await assert.rejects(() => zipApi.readZip(hugeFakeBlob, { maxTotalSize: 1024 }), /超出安全上限/);
    assert.equal(touched, false, 'arrayBuffer() must not be called before checking size');

    // Streaming DEFLATE bomb that lies about its uncompressed size in the ZIP header.
    const payload = new TextEncoder().encode('A'.repeat(512 * 1024));
    const comp = new Uint8Array(deflateRawSync(payload));
    const lyingZip = buildRawZipEntry('bomb.bin', new Uint8Array(1024), comp, 8); // header claims only 1024 bytes
    await assert.rejects(
        () => zipApi.readZip(lyingZip, { maxFileSize: 4 * 1024, maxTotalSize: 8 * 1024 }),
        /超出安全上限|大小/
    );

    // Environments without DecompressionStream('deflate-raw') get a clear readable error.
    const savedDS = globalThis.DecompressionStream;
    globalThis.DecompressionStream = class {
        constructor(format) { if (format === 'deflate-raw') throw new Error('not supported'); }
    };
    try {
        await assert.rejects(() => zipApi.readZip(lyingZip), /deflate-raw.*不支持|不支持.*deflate-raw/);
    } finally {
        globalThis.DecompressionStream = savedDS;
    }
});

test('orphan cleanup skips candidates that gain in-memory references during cleanup', async () => {
    const store = assetsApi.createAssetStore({ storageAdapter: makeMemoryAdapter() });
    await store.saveBlob(new Blob([PNG_BYTES], { type: 'image/png' }), { assetId: 'img_newref' });
    await store.saveBlob(new Blob([PNG_BYTES], { type: 'image/png' }), { assetId: 'img_true_orphan' });
    const db = makeStoredDb({ characters: [{ uuid: 'c1' }], chat_c1: [] });
    const live = { currentChat: [] };
    const origList = store.listAssetIds.bind(store);
    // Simulate a new in-memory reference appearing right after listing candidates.
    store.listAssetIds = async () => {
        const ids = await origList();
        live.currentChat.push({ generatedImages: [{ assetId: 'img_newref' }] });
        return ids;
    };
    const { api } = loadCloudBackup({ window: { RPHubStorage: db } });
    const result = await api.executeOrphanCleanup({ assetStore: store, db, live, graceMs: 0 });
    assert.equal(result.deleted, 1);
    const remaining = await store.listAssetIds();
    assert.ok(remaining.includes('img_newref'), 'newly referenced asset kept');
    assert.ok(!remaining.includes('img_true_orphan'));
});

test('orphan cleanup respects persisted createdAt grace window across tabs', async () => {
    const store = assetsApi.createAssetStore({ storageAdapter: makeMemoryAdapter() });
    await store.saveBlob(new Blob([PNG_BYTES], { type: 'image/png' }), { assetId: 'img_other_tab_fresh', createdAt: Date.now() });
    await store.saveBlob(new Blob([PNG_BYTES], { type: 'image/png' }), { assetId: 'img_old_orphan', createdAt: Date.now() - 180_000 });
    const db = makeStoredDb({ characters: [{ uuid: 'c1' }], chat_c1: [] });
    const { api } = loadCloudBackup({ window: { RPHubStorage: db } });
    const plan = await api.planOrphanCleanup({ assetStore: store, db });
    assert.deepEqual(Array.from(plan.orphanIds), ['img_old_orphan']);
    const result = await api.executeOrphanCleanup({ assetStore: store, db });
    assert.equal(result.deleted, 1);
    const remaining = await store.listAssetIds();
    assert.ok(remaining.includes('img_other_tab_fresh'), 'recently written asset protected across tabs');
    assert.ok(!remaining.includes('img_old_orphan'));
});

test('concurrent orphan cleanup cannot delete snapshot-referenced images mid ZIP export', async () => {
    const store = assetsApi.createAssetStore({ storageAdapter: makeMemoryAdapter() });
    await store.saveBlob(new Blob([PNG_BYTES], { type: 'image/png' }), { assetId: 'img_keep_export' });
    await store.saveBlob(new Blob([PNG_BYTES], { type: 'image/png' }), { assetId: 'img_real_orphan' });
    const stored = baseStored();
    stored.characters = [{ uuid: 'c-conc', name: 'Conc' }];
    stored['chat_c-conc'] = [{ role: 'assistant', content: '', generatedImages: [{ assetId: 'img_keep_export' }, { assetId: 'img_keep_2' }] }];
    const db = makeStoredDb(stored);
    // Delay the second exportAsset read to widen the race window: an unserialized cleanup would
    // run while the export is paused between reading its first and second referenced asset.
    await store.saveBlob(new Blob([JPEG_BYTES], { type: 'image/jpeg' }), { assetId: 'img_keep_2' });
    const origExport = store.exportAsset.bind(store);
    let releaseFirst;
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    let markFirstStarted;
    const firstStarted = new Promise(resolve => { markFirstStarted = resolve; });
    let reads = 0;
    store.exportAsset = async (id) => {
        reads++;
        if (reads === 1) {
            markFirstStarted();
            await firstGate;
        }
        return origExport(id);
    };
    const { api, localApi } = loadCloudBackup({ window: { RPHubStorage: db } });
    const exportPromise = api.buildZipBackup({ assetStore: store });
    await firstStarted;
    // While export is paused holding the media lock, orphan cleanup must NOT proceed to delete.
    let cleanupFinished = false;
    const cleanupPromise = api.executeOrphanCleanup({ assetStore: store, db, graceMs: 0 }).then(r => { cleanupFinished = true; return r; });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(cleanupFinished, false, 'orphan cleanup must wait for in-flight ZIP export lock');
    assert.ok((await store.listAssetIds()).includes('img_keep_export'), 'referenced asset not deleted during export');
    releaseFirst();
    const [built, cleaned] = await Promise.all([exportPromise, cleanupPromise]);
    assert.equal(built.assetCount, 2, 'all referenced images exported');
    const inspected = await api.inspectZipBackup(await built.blob.arrayBuffer());
    assert.equal(inspected.assets.length, 2);
    assert.equal(inspected.missingAssetIds.length, 0);
    assert.ok(inspected.assets.every(a => a.assetId === 'img_keep_export' || a.assetId === 'img_keep_2'));
    assert.ok(cleaned.deleted >= 1, 'queued cleanup runs after export releases lock');
    assert.ok(!(await store.listAssetIds()).includes('img_real_orphan'), 'true orphan removed after export');

    // Also verify localApi exposes the direct programmatic interface and shares the same lock map.
    assert.equal(typeof localApi.buildZipBackup, 'function');
    assert.equal(typeof localApi.withImageAssetLock, 'function');
    // Cross-module lock sharing: a lock held via RPHubLocalBackup blocks RPHubCloudBackup cleanup.
    let releaseLocal;
    const hold = localApi.withImageAssetLock('media', () => new Promise(r => { releaseLocal = r; }));
    await new Promise(resolve => setTimeout(resolve, 5));
    let cloudCleaned = false;
    const cloudCleanup = api.executeOrphanCleanup({ assetStore: store, db }).then(() => { cloudCleaned = true; });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(cloudCleaned, false, 'cloud-backup cleanup shares lock with local-backup');
    releaseLocal();
    await hold;
    await cloudCleanup;
});

test('previewBackup allows ZIP container overhead and rejects oversized ZIP before calling file.arrayBuffer()', async () => {
    const { api } = loadCloudBackup({ window: { RPHubStorage: makeStoredDb(baseStored()), rebindTavernBooks: async () => {} } });
    const ui = api.useBackup({ saveAll: async () => {}, toast: () => {} });
    let arrayBufferCalled = false;
    const hugeZip = {
        name: 'huge.zip',
        type: 'application/zip',
        size: api.ZIP_LIMITS.maxTotalSize + 64 * 1024 * 1024 + 1,
        arrayBuffer: async () => {
            arrayBufferCalled = true;
            throw new Error('must not allocate huge zip');
        }
    };
    await ui.previewBackup(hugeZip);
    assert.equal(arrayBufferCalled, false, 'file.arrayBuffer() must not be called for oversized ZIP');
    assert.match(ui.backup.error, /超出安全上限/);

    let overheadProbeCalled = false;
    const nearLimitZip = {
        name: 'near-limit.zip',
        type: 'application/zip',
        size: api.ZIP_LIMITS.maxTotalSize + 1024,
        arrayBuffer: async () => {
            overheadProbeCalled = true;
            throw new Error('reached readZip');
        }
    };
    await ui.previewBackup(nearLimitZip);
    assert.equal(overheadProbeCalled, true, 'ZIP container overhead within maxInputSize should reach readZip');
    assert.match(ui.backup.error, /reached readZip/);
});

test('image-zip: default maxTotalSize is 256 MiB and STORE entries are zero-copy subarray views', async () => {
    assert.equal(zipApi.LIMITS.maxTotalSize, 256 * 1024 * 1024);
    const built = await zipApi.createZip([{ name: 'a.bin', data: PNG_BYTES }], { compress: false });
    const buf = Uint8Array.from(built).buffer;
    const view = new Uint8Array(buf);
    const idx = view.findIndex((_, i) => i + PNG_BYTES.length <= view.length
        && PNG_BYTES.every((b, j) => view[i + j] === b));
    assert.ok(idx >= 0);
    const entries = await zipApi.readZip(buf);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].method, 0);
    assert.equal(entries[0].data.buffer, buf, 'STORE entry must share the input ArrayBuffer');
    assert.equal(entries[0].data.byteOffset, idx, 'STORE entry must be a view at the data offset');

    const { api } = loadCloudBackup();
    assert.equal(api.ZIP_LIMITS.maxTotalSize, 256 * 1024 * 1024);
});

test('local-backup: withImageAssetLock uses cross-tab Web Locks API and is reentrant-safe', async () => {
    const calls = [];
    const held = new Set();
    const mockLocks = {
        request: async (name, cb) => {
            calls.push(name);
            assert.equal(held.has(name), false, `lock ${name} must not be re-acquired while held`);
            held.add(name);
            try { return await cb(); } finally { held.delete(name); }
        }
    };
    const { localApi } = loadCloudBackup({ sandbox: { navigator: { locks: mockLocks } } });
    let concurrent = 0;
    let maxConcurrent = 0;
    const results = await Promise.all([
        localApi.withImageAssetLock('media', async () => {
            concurrent++;
            maxConcurrent = Math.max(maxConcurrent, concurrent);
            // Reentrant acquisition on the same key must not deadlock on navigator.locks.
            const innerPromise = localApi.withImageAssetLock('media', async () => {
                await new Promise(r => setTimeout(r, 5));
                return 'inner';
            });
            const inner = await innerPromise;
            await new Promise(r => setTimeout(r, 5));
            concurrent--;
            return `outer:${inner}`;
        }),
        localApi.withImageAssetLock('media', async () => {
            concurrent++;
            maxConcurrent = Math.max(maxConcurrent, concurrent);
            await new Promise(r => setTimeout(r, 5));
            concurrent--;
            return 'second';
        })
    ]);
    assert.deepEqual(results, ['outer:inner', 'second']);
    assert.equal(maxConcurrent, 1, 'tasks for the same key must run serially');
    assert.deepEqual(calls, ['rphub-media:media', 'rphub-media:media'], 'each non-reentrant task requests rphub-media:<key> once');
    assert.equal(held.size, 0);
});

test('local-backup: JSON/ZIP backup preserves whitelisted resolution and moderation params and drops invalid values', async () => {
    const initialStored = baseStored();
    initialStored.settings.imageProviderId = 'sta1n-ai';
    initialStored.settings.imageProviders['sta1n-ai'] = {
        id: 'sta1n-ai',
        driver: 'openai-images',
        baseUrl: 'https://cdn.sta1n.cn/v1',
        model: 'gpt-image-1.5',
        size: '竖图',
        params: {
            resolution: '4K',
            moderation: 'LOW',
            promptOptimize: false,
            promptModerationRetry: false,
            promptOptimizeModel: 'assist',
            gptApiMode: 'responses',
            responsesModel: 'gpt-5',
            responsesUseInstructions: false,
            responsesInstructions: 'custom system prompt'
        }
    };
    initialStored.settings.imageProviders['aihubmix'] = {
        id: 'aihubmix',
        driver: 'aihubmix',
        baseUrl: 'https://aihubmix.com/ai/v1',
        model: 'gpt-image-1',
        size: 'auto',
        params: {
            resolution: '8k',
            moderation: 'strict',
            endpointMode: 'unified',
            promptOptimize: 'no',
            promptModerationRetry: 'no',
            promptOptimizeModel: 'other',
            gptApiMode: 'invalid',
            responsesUseInstructions: 'no'
        }
    };

    const sourceDb = makeStoredDb(initialStored);
    const sourceStore = assetsApi.createAssetStore({ storageAdapter: makeMemoryAdapter() });
    const { api: exporter, localApi } = loadCloudBackup({ window: { RPHubStorage: sourceDb } });

    const sanitized = localApi.sanitizePreferencesForBackup(initialStored.settings);
    assert.equal(sanitized.imageProviders['sta1n-ai'].params.resolution, '4k');
    assert.equal(sanitized.imageProviders['sta1n-ai'].params.moderation, 'low');
    assert.equal(sanitized.imageProviders['sta1n-ai'].params.promptOptimize, false);
    assert.equal(sanitized.imageProviders['sta1n-ai'].params.promptModerationRetry, false);
    assert.equal(sanitized.imageProviders['sta1n-ai'].params.promptOptimizeModel, 'assist');
    assert.equal(sanitized.imageProviders['sta1n-ai'].params.gptApiMode, 'responses');
    assert.equal(sanitized.imageProviders['sta1n-ai'].params.responsesModel, 'gpt-5');
    assert.equal(sanitized.imageProviders['sta1n-ai'].params.responsesUseInstructions, false);
    assert.equal(sanitized.imageProviders['sta1n-ai'].params.responsesInstructions, 'custom system prompt');
    assert.equal('resolution' in sanitized.imageProviders['aihubmix'].params, false);
    assert.equal('moderation' in sanitized.imageProviders['aihubmix'].params, false);
    assert.equal('promptOptimize' in sanitized.imageProviders['aihubmix'].params, false);
    assert.equal('promptModerationRetry' in sanitized.imageProviders['aihubmix'].params, false);
    assert.equal('promptOptimizeModel' in sanitized.imageProviders['aihubmix'].params, false);
    assert.equal('gptApiMode' in sanitized.imageProviders['aihubmix'].params, false);
    assert.equal('responsesUseInstructions' in sanitized.imageProviders['aihubmix'].params, false);
    assert.equal(sanitized.imageProviders['aihubmix'].params.endpointMode, 'unified');

    // Full ZIP export -> fresh device import roundtrip
    const built = await exporter.buildZipBackup({ assetStore: sourceStore });
    const freshDb = makeStoredDb({
        ...baseStored(),
        settings: { imageProviderVersion: 1, imageProviderId: 'sta1n-nai', imageProviders: {} }
    });
    const freshStore = assetsApi.createAssetStore({ storageAdapter: makeMemoryAdapter() });
    const targetBundle = loadCloudBackup({
        window: { RPHubStorage: freshDb, rebindTavernBooks: async () => {} }
    });
    const ui = targetBundle.api.useBackup({
        saveAll: async () => {},
        toast: () => {},
        assetStore: freshStore
    });
    const file = new File([await built.blob.arrayBuffer()], 'backup-params.zip', { type: 'application/zip' });
    await ui.openBackup('local');
    await ui.previewBackup(file);
    assert.equal(ui.backup.error, '', 'ZIP preview error: ' + ui.backup.error);
    ui.backup.includeConfig = true;
    await ui.importBackup();
    assert.equal(ui.backup.error, '', 'ZIP import error: ' + ui.backup.error);

    const restoredSettings = await freshDb.getStoredValue('settings');
    assert.equal(restoredSettings.imageProviders['sta1n-ai'].params.resolution, '4k');
    assert.equal(restoredSettings.imageProviders['sta1n-ai'].params.moderation, 'low');
    assert.equal(restoredSettings.imageProviders['sta1n-ai'].params.promptOptimize, false);
    assert.equal(restoredSettings.imageProviders['sta1n-ai'].params.promptModerationRetry, false);
    assert.equal(restoredSettings.imageProviders['sta1n-ai'].params.gptApiMode, 'responses');
    assert.equal(restoredSettings.imageProviders['sta1n-ai'].params.responsesModel, 'gpt-5');
    assert.equal('resolution' in restoredSettings.imageProviders['aihubmix'].params, false);
    assert.equal('moderation' in restoredSettings.imageProviders['aihubmix'].params, false);
});
