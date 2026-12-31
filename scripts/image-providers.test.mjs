import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
globalThis.window = {};
const providers = require('../assets/js/image-providers.js');
const sta1n = require('../assets/js/image-drivers/sta1n-nai.js');

const {
    IMAGE_PROVIDER_VERSION,
    IMAGE_PROVIDER_KEYS_STORAGE_KEY,
    DEFAULT_PROVIDER_ID,
    PRESETS,
    DRIVER_LABELS,
    normalizeBaseUrl,
    redactSecret,
    createDefaultProviderConfig,
    createCustomProviderId,
    createDefaultSettingsFragment,
    migrateLegacyImageSettings,
    migrateLegacyBackupPreferences,
    sanitizeImageRecord,
    resolveSizeToDimensions
} = providers;

test('registry constants, UMD window mount and presets are complete and frozen', () => {
    assert.equal(globalThis.window.RPHubImageProviders, providers);
    assert.equal(globalThis.window.RPHubImageDrivers['sta1n-nai'], sta1n);
    assert.equal(IMAGE_PROVIDER_VERSION, 1);
    assert.equal(IMAGE_PROVIDER_KEYS_STORAGE_KEY, 'rp_hub_image_provider_keys');
    assert.equal(DEFAULT_PROVIDER_ID, 'sta1n-nai');
    assert.ok(Object.isFrozen(PRESETS));

    for (const id of ['sta1n-nai', 'sta1n-ai', 'aihubmix', 'custom']) {
        assert.ok(PRESETS[id], `missing preset ${id}`);
        assert.equal(PRESETS[id].id, id);
        assert.ok(Object.isFrozen(PRESETS[id]));
    }
    assert.deepEqual(
        {
            id: PRESETS['sta1n-nai'].id,
            name: PRESETS['sta1n-nai'].name,
            driver: PRESETS['sta1n-nai'].driver,
            baseUrl: PRESETS['sta1n-nai'].baseUrl,
            authType: PRESETS['sta1n-nai'].authType,
            supportsBalance: PRESETS['sta1n-nai'].supportsBalance,
            supportsStyles: PRESETS['sta1n-nai'].supportsStyles,
            supportsModelsFetch: PRESETS['sta1n-nai'].supportsModelsFetch,
            defaultModel: PRESETS['sta1n-nai'].defaultModel,
            defaultStyle: PRESETS['sta1n-nai'].defaultStyle,
            defaultSize: PRESETS['sta1n-nai'].defaultSize
        },
        {
            id: 'sta1n-nai',
            name: 'STA1N NAI',
            driver: 'sta1n-nai',
            baseUrl: 'https://nai.sta1n.cn',
            authType: 'token-query',
            supportsBalance: true,
            supportsStyles: true,
            supportsModelsFetch: false,
            defaultModel: 'nai-diffusion-4-5-full',
            defaultStyle: 'vertical',
            defaultSize: '竖图'
        }
    );
    assert.deepEqual(PRESETS['sta1n-nai'].models.map(m => m.value), [
        'nai-diffusion-4-5-full', 'nai-diffusion-5-full'
    ]);

    assert.equal(PRESETS['sta1n-ai'].driver, 'openai-images');
    assert.equal(PRESETS['sta1n-ai'].baseUrl, 'https://cdn.sta1n.cn/v1');
    assert.equal(PRESETS['sta1n-ai'].authType, 'bearer');
    assert.equal(PRESETS['sta1n-ai'].supportsModelsFetch, true);
    assert.equal(PRESETS['sta1n-ai'].supportsBalance, false);
    assert.equal(PRESETS['sta1n-ai'].supportsStyles, false);
    assert.equal(PRESETS['sta1n-ai'].defaultModel, '');
    assert.equal(PRESETS['sta1n-ai'].defaultSize, '竖图');

    assert.equal(PRESETS.aihubmix.driver, 'aihubmix');
    assert.equal(PRESETS.aihubmix.baseUrl, 'https://aihubmix.com/ai/v1');
    assert.equal(PRESETS.aihubmix.fallbackBaseUrl, 'https://aihubmix.com/v1');
    assert.equal(PRESETS.aihubmix.authType, 'bearer');
    assert.equal(PRESETS.aihubmix.supportsModelsFetch, true);
    assert.equal(PRESETS.aihubmix.defaultSize, '竖图');

    assert.ok(PRESETS.custom.supportedDrivers.includes('openai-images'));
    assert.ok(PRESETS.custom.supportedDrivers.includes('aihubmix'));
    assert.ok(PRESETS.custom.supportedDrivers.includes('sta1n-nai'));
    assert.deepEqual([...PRESETS.custom.supportedAuthTypes], ['bearer', 'api-key', 'none']);

    for (const driverId of ['sta1n-nai', 'openai-images', 'aihubmix']) {
        assert.ok(DRIVER_LABELS[driverId]?.label);
        assert.ok(DRIVER_LABELS[driverId]?.description);
    }
});

test('normalizeBaseUrl, custom IDs and default settings fragment', () => {
    assert.equal(normalizeBaseUrl('  https://nai.sta1n.cn/// '), 'https://nai.sta1n.cn');
    assert.equal(normalizeBaseUrl('https://sta1n.ai/v1/'), 'https://sta1n.ai/v1');
    assert.equal(normalizeBaseUrl(''), '');

    const id1 = createCustomProviderId();
    const id2 = createCustomProviderId();
    assert.match(id1, /^custom-[0-9a-f-]{36}$/i);
    assert.notEqual(id1, id2);

    const customCfg = createDefaultProviderConfig(id1, { driver: 'aihubmix', baseUrl: 'https://example.com/v1/' });
    assert.equal(customCfg.id, id1);
    assert.equal(customCfg.driver, 'aihubmix');
    assert.equal(customCfg.baseUrl, 'https://example.com/v1');

    const fragment = createDefaultSettingsFragment();
    assert.deepEqual(Object.keys(fragment).sort(), ['imageGenCount', 'imageProviderId', 'imageProviderVersion', 'imageProviders'].sort());
    assert.equal(fragment.imageProviderVersion, 1);
    assert.equal(fragment.imageProviderId, 'sta1n-nai');
    assert.equal(fragment.imageGenCount, 2);
    assert.equal(fragment.imageProviders['sta1n-nai'].baseUrl, 'https://nai.sta1n.cn');
});

test('migrateLegacyImageSettings migrates legacy settings losslessly without mutating input', () => {
    const legacy = {
        imageGenKey: '  secret-token-123  ',
        imageModel: 'nai-diffusion-5-full',
        imageStyle: 'custom',
        customImageArtists: 'artist:foo, artist:bar',
        imageSize: '横图',
        imageGenCount: 5
    };
    const snapshot = JSON.parse(JSON.stringify(legacy));
    const result = migrateLegacyImageSettings(legacy);

    assert.equal(result.migrated, true);
    assert.equal(result.removeLegacyKey, true);
    assert.equal(result.keys['sta1n-nai'], '  secret-token-123  ');
    const slot = result.settingsPatch.imageProviders['sta1n-nai'];
    assert.equal(slot.model, 'nai-diffusion-5-full');
    assert.equal(slot.style, 'custom');
    assert.equal(slot.customImageArtists, 'artist:foo, artist:bar');
    assert.equal(slot.size, '横图');
    assert.equal(result.settingsPatch.imageGenCount, 5);
    assert.equal(result.settingsPatch.imageProviderId, 'sta1n-nai');
    assert.equal(result.settingsPatch.imageProviderVersion, 1);
    assert.equal(result.settingsPatch.imageGenKey, '');
    assert.equal(result.settingsPatch.token, undefined);
    assert.ok(!JSON.stringify(result.settingsPatch).includes('secret-token-123'));
    assert.deepEqual(legacy, snapshot);

    // Existing non-empty key in the keys store wins over stale legacy key.
    const withExisting = migrateLegacyImageSettings(legacy, { 'sta1n-nai': 'newer-key' });
    assert.equal(withExisting.keys['sta1n-nai'], 'newer-key');
});

test('migrateLegacyImageSettings is idempotent and preserves unknown models and custom instances', () => {
    const legacy = {
        imageGenKey: 'tok-abcdef',
        imageModel: 'nai-diffusion-x-experimental-unknown',
        imageStyle: 'galgame',
        customImageArtists: '',
        imageSize: '奇怪尺寸(横版)',
        imageGenCount: 99
    };
    const first = migrateLegacyImageSettings(legacy);

    // Re-running with legacy fields still present (e.g. double-applied patch before cleanup).
    const mergedState = { ...legacy, ...first.settingsPatch };
    const second = migrateLegacyImageSettings(mergedState, first.keys);
    assert.equal(second.migrated, false);
    assert.equal(second.settingsPatch.imageProviders['sta1n-nai'].model, 'nai-diffusion-x-experimental-unknown');
    assert.equal(second.settingsPatch.imageProviders['sta1n-nai'].style, 'galgame');
    assert.equal(second.settingsPatch.imageProviders['sta1n-nai'].size, '横图');
    assert.equal(second.settingsPatch.imageGenCount, 8);
    assert.equal(second.keys['sta1n-nai'], 'tok-abcdef');

    // Versioned settings with custom instances keep unknown providers, custom drivers and models.
    const versioned = {
        imageProviderVersion: 1,
        imageProviderId: 'custom-1111-2222',
        imageProviders: {
            'sta1n-nai': { model: 'my-custom-nai-model', baseUrl: 'https://mirror.example.com/' },
            'custom-1111-2222': { driver: 'openai-images', name: '我的站点', baseUrl: 'https://api.example.com/v1/', model: 'flux-unknown', customField: 42 }
        },
        imageGenCount: 3
    };
    const migrated = migrateLegacyImageSettings(versioned);
    assert.equal(migrated.settingsPatch.imageProviderId, 'custom-1111-2222');
    assert.equal(migrated.settingsPatch.imageProviders['sta1n-nai'].model, 'my-custom-nai-model');
    assert.equal(migrated.settingsPatch.imageProviders['sta1n-nai'].baseUrl, 'https://mirror.example.com');
    assert.equal(migrated.settingsPatch.imageProviders['sta1n-nai'].size, '竖图');
    const customInstance = migrated.settingsPatch.imageProviders['custom-1111-2222'];
    assert.equal(customInstance.name, '我的站点');
    assert.equal(customInstance.model, 'flux-unknown');
    assert.equal(customInstance.customField, 42);
    assert.equal(migrated.settingsPatch.imageGenCount, 3);

    // Re-running migration on its own output produces an equivalent result.
    const rerun = migrateLegacyImageSettings({ ...versioned, ...migrated.settingsPatch }, migrated.keys);
    assert.deepEqual(rerun.settingsPatch, migrated.settingsPatch);
});

test('migrateLegacyBackupPreferences never includes or leaks secrets', () => {
    const raw = {
        imageGenKey: 'super-secret-backup-key',
        imageApiKey: 'another-secret',
        apiKey: 'chat-secret',
        token: 'raw-token',
        imageModel: 'nai-diffusion-5-full',
        imageStyle: 'comicDoujin',
        customImageArtists: 'artist:custom',
        imageSize: '方图',
        imageGenCount: 4
    };
    const patch = migrateLegacyBackupPreferences(raw);
    const serialized = JSON.stringify(patch);
    for (const secret of ['super-secret-backup-key', 'another-secret', 'chat-secret', 'raw-token']) {
        assert.ok(!serialized.includes(secret));
    }
    assert.equal(patch.imageGenKey, undefined);
    assert.equal(patch.imageProviderId, 'sta1n-nai');
    const slot = patch.imageProviders['sta1n-nai'];
    assert.equal(slot.model, 'nai-diffusion-5-full');
    assert.equal(slot.style, 'comicDoujin');
    assert.equal(slot.customImageArtists, 'artist:custom');
    assert.equal(slot.size, '方图');
    assert.equal(patch.imageGenCount, 4);
});

test('redactSecret and sanitizeImageRecord strip tokens and credentials', () => {
    const secret = 'nai-key-99887766';
    const dirty = `Failed https://nai.sta1n.cn/api/jobs/abc?token=${encodeURIComponent(secret)}&x=1 Authorization: Bearer ${secret} body ${secret}`;
    const clean = redactSecret(dirty, [secret]);
    assert.ok(!clean.includes(secret));
    assert.ok(clean.includes('token=***'));

    const headersClean = redactSecret('Authorization: Bearer abcdefghijk.123456', []);
    assert.ok(!headersClean.includes('abcdefghijk'));

    const record = {
        tag: 'cat girl',
        size: '竖图',
        id: 'job-1',
        status: 'done',
        imageUrl: 'https://nai.sta1n.cn/api/jobs/job-1/content?token=leaked-token-123&nocache=1',
        token: 'leaked-token-123'
    };
    const sanitized = sanitizeImageRecord(record);
    assert.ok(!JSON.stringify(sanitized).includes('leaked-token-123'));
    assert.ok(!('token' in sanitized));
    assert.equal(sanitized.imageUrl, 'https://nai.sta1n.cn/api/jobs/job-1/content?nocache=1');
    // Original untouched
    assert.ok(record.imageUrl.includes('token='));

    // Legacy persisted shape without token query stays identical.
    assert.equal(
        sanitizeImageRecord({ imageUrl: '/api/jobs/1/content?token=x' }).imageUrl,
        '/api/jobs/1/content'
    );
});

test('resolveSizeToDimensions maps all three canonical sizes', () => {
    assert.deepEqual(resolveSizeToDimensions('竖图'), {
        width: 832, height: 1216, ratio: '832 / 1216', openaiSize: '1024x1536', aspectRatio: '2:3'
    });
    assert.deepEqual(resolveSizeToDimensions('横图'), {
        width: 1216, height: 832, ratio: '1216 / 832', openaiSize: '1536x1024', aspectRatio: '3:2'
    });
    assert.deepEqual(resolveSizeToDimensions('方图'), {
        width: 1024, height: 1024, ratio: '1', openaiSize: '1024x1024', aspectRatio: '1:1'
    });
});

test('sta1n-nai driver exports constants, capabilities and validate', () => {
    assert.equal(sta1n.DEFAULT_PARAMS.steps, '40');
    assert.equal(sta1n.DEFAULT_PARAMS.scale, '6');
    assert.equal(sta1n.DEFAULT_PARAMS.cfg, '0');
    assert.equal(sta1n.DEFAULT_PARAMS.sampler, 'k_dpmpp_2m_sde');
    assert.equal(sta1n.DEFAULT_PARAMS.noise_schedule, 'karras');
    assert.deepEqual([...sta1n.V5_UNSUPPORTED_STYLES], ['r18', 'lolita25d', 'anime']);
    assert.deepEqual({ ...sta1n.capabilities }, {
        asyncJobs: true, balance: true, styles: true, negativePrompt: true, modelsFetch: false, legacyGenerateUrl: true
    });
    assert.ok(sta1n.DEFAULT_NEGATIVE_PROMPT.startsWith('{{{{bad anatomy}}}}'));

    assert.deepEqual(sta1n.validate({ baseUrl: 'https://nai.sta1n.cn' }, 'abc'), { valid: true, errors: [] });
    assert.equal(sta1n.validate({ baseUrl: 'https://nai.sta1n.cn' }, '  ').valid, false);
    assert.equal(sta1n.validate({ baseUrl: 'not-a-url' }, 'abc').valid, false);
    assert.equal(sta1n.validate({ baseUrl: '' }, 'abc').valid, false); // explicit empty baseUrl rejected
    assert.ok(sta1n.validate({ baseUrl: '' }, 'abc').errors.some(e => e.includes('未配置有效 Base URL')));
    assert.equal(sta1n.validate({}, 'abc').valid, true); // builtin preset default when omitted
});

test('sta1n-nai submit payload is 100% identical to app.js original body and headers', async () => {
    // app.js now routes generation through imageGenerationService -> driver; verify parity against the canonical driver literal.
    const driverSource = readFileSync(new URL('../assets/js/image-drivers/sta1n-nai.js', import.meta.url), 'utf8');
    const originalNeg = driverSource.match(/const DEFAULT_NEGATIVE_PROMPT = '([^']+)'/)[1];
    assert.equal(sta1n.DEFAULT_NEGATIVE_PROMPT, originalNeg);

    const calls = [];
    const fetchImpl = async (url, options) => {
        calls.push({ url, options });
        return {
            ok: true,
            text: async () => JSON.stringify({ id: 'job-xyz', status: 'queued', queuePosition: 1 })
        };
    };
    const request = { tag: '1girl, solo, cat ears', fresh: false };
    const job = await sta1n.submit(request, { key: 'tok 123/+', fetchImpl });
    assert.equal(job.id, 'job-xyz');

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://nai.sta1n.cn/api/jobs');
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(calls[0].options.headers['content-type'], 'application/json');
    const body = JSON.parse(calls[0].options.body);
    assert.deepEqual(Object.keys(body), [
        'tag', 'token', 'model', 'artist', 'size', 'steps', 'scale', 'cfg', 'sampler', 'negative', 'nocache', 'noise_schedule'
    ]);
    assert.equal(body.tag, '1girl, solo, cat ears');
    assert.equal(body.token, 'tok 123/+');
    assert.equal(body.model, 'nai-diffusion-4-5-full');
    assert.equal(body.size, '竖图');
    assert.equal(body.steps, '40');
    assert.equal(body.scale, '6');
    assert.equal(body.cfg, '0');
    assert.equal(body.sampler, 'k_dpmpp_2m_sde');
    assert.equal(body.negative, originalNeg);
    assert.equal(body.nocache, '0');
    assert.equal(body.noise_schedule, 'karras');
    assert.ok(body.artist.length > 0);

    // fresh reroll => nocache '1', custom baseUrl respected
    await sta1n.submit(
        { tag: 't', fresh: true, artist: 'custom artist' },
        { key: 'k', baseUrl: 'https://mirror.sta1n.cn/', fetchImpl }
    );
    const second = JSON.parse(calls[1].options.body);
    assert.equal(second.nocache, '1');
    assert.equal(second.artist, 'custom artist');
    assert.equal(calls[1].url, 'https://mirror.sta1n.cn/api/jobs');
});

test('sta1n-nai poll performs a single status query per call and redacts errors', async () => {
    let attempts = 0;
    const urls = [];
    const fetchImpl = async (url) => {
        urls.push(url);
        attempts += 1;
        if (attempts === 1) return { ok: true, text: async () => JSON.stringify({ id: 'job 1', status: 'running' }) };
        return { ok: true, text: async () => JSON.stringify({ id: 'job 1', status: 'done', imageUrl: '/api/jobs/job%201/content' }) };
    };
    const first = await sta1n.poll({ id: 'job 1', status: 'queued' }, { key: 'tok en', fetchImpl, pollIntervalMs: 0 });
    assert.equal(first.status, 'running');
    assert.equal(attempts, 1, 'poll must not loop internally');
    const second = await sta1n.poll('job 1', { key: 'tok en', fetchImpl, pollIntervalMs: 0 });
    assert.equal(second.status, 'done');
    assert.equal(attempts, 2);
    assert.equal(urls[0], 'https://nai.sta1n.cn/api/jobs/job%201?token=tok%20en');

    // Failure throws immediately with token redacted (retries are owned by image-generation.js).
    let failAttempts = 0;
    const failingFetch = async () => {
        failAttempts++;
        return { ok: false, status: 500, text: async () => 'boom token=secret-tok-xyz' };
    };
    await assert.rejects(
        sta1n.poll('job2', { key: 'secret-tok-xyz', fetchImpl: failingFetch, pollIntervalMs: 0 }),
        err => {
            assert.ok(!err.message.includes('secret-tok-xyz'));
            return true;
        }
    );
    assert.equal(failAttempts, 1);

    // resolveImageUrl parity with renderGeneratedImageJob
    assert.equal(
        sta1n.resolveImageUrl({ imageUrl: '/api/jobs/1/content?token=x' }, 'https://nai.sta1n.cn/', 'tok'),
        'https://nai.sta1n.cn/api/jobs/1/content?token=x'
    );
    assert.equal(
        sta1n.resolveImageUrl({ id: 'a b' }, 'https://nai.sta1n.cn', 't o k'),
        'https://nai.sta1n.cn/api/jobs/a%20b/content?token=t%20o%20k'
    );
    assert.equal(sta1n.resolveImageUrl({}, 'https://nai.sta1n.cn', 'tok'), '');
});

test('sta1n-nai fetchBalance and probe match original app.js requests', async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
        calls.push({ url, options });
        return { ok: true, json: async () => ({ status: 'ok', type: 'sta1n', data: { value: '1234' } }) };
    };
    const result = await sta1n.fetchBalance({ key: '  quota-token ', fetchImpl });
    assert.equal(result.balance, 1234);
    assert.equal(calls[0].url, 'https://nai.sta1n.cn/api/api/getUser');
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(calls[0].options.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(calls[0].options.body), { toUserId: 'quota-token' });

    await assert.rejects(sta1n.fetchBalance({ key: '', fetchImpl }));
    await assert.rejects(sta1n.fetchBalance({
        key: 'abc',
        fetchImpl: async () => ({ ok: true, json: async () => ({ status: 'error' }) })
    }));

    // probe uses HEAD no-cors
    const probeCalls = [];
    await sta1n.probe({
        baseUrl: 'https://nai.sta1n.cn/',
        fetchImpl: async (url, opts) => { probeCalls.push({ url, opts }); return { ok: true }; }
    });
    assert.equal(probeCalls[0].url, 'https://nai.sta1n.cn');
    assert.equal(probeCalls[0].opts.method, 'HEAD');
    assert.equal(probeCalls[0].opts.mode, 'no-cors');
});

test('V5 style filtering, resolveImage fallback and legacy /generate URL match character/index.html', async () => {
    const styles = [
        { value: 'vertical' }, { value: 'comicDoujin' }, { value: 'r18' },
        { value: 'lolita25d' }, { value: 'anime' }, { value: 'galgame' }, { value: 'custom' }
    ];
    assert.equal(sta1n.filterStylesForModel('nai-diffusion-4-5-full', styles).length, 7);
    const v5Styles = sta1n.filterStylesForModel('nai-diffusion-5-full', styles).map(s => s.value);
    assert.deepEqual(v5Styles, ['vertical', 'comicDoujin', 'galgame', 'custom']);
    assert.equal(sta1n.normalizeStyleForModel('r18', 'nai-diffusion-5-full'), 'vertical');
    assert.equal(sta1n.normalizeStyleForModel('r18', 'nai-diffusion-4-5-full'), 'r18');

    // resolveImage: CORS fetch failure falls back to token-free persistent imageUrl + transient displayUrl
    const resolved = await sta1n.resolveImage(
        { id: 'job-9', status: 'done' },
        { key: 'secret-tok', fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }
    );
    assert.equal(resolved.blob, null);
    assert.ok(!resolved.imageUrl.includes('secret-tok'));
    assert.equal(resolved.imageUrl, 'https://nai.sta1n.cn/api/jobs/job-9/content');
    assert.ok(resolved.displayUrl.includes('token=secret-tok'));

    // resolveImage: successful fetch returns Blob and clean persistent URL
    const pngBlob = new Blob(['png-bytes'], { type: 'image/png' });
    const okResolved = await sta1n.resolveImage(
        { id: 'job-10', status: 'done' },
        { key: 'secret-tok', fetchImpl: async () => ({ ok: true, blob: async () => pngBlob, headers: { get: () => 'image/png' } }) }
    );
    assert.equal(okResolved.blob, pngBlob);
    assert.equal(okResolved.mimeType, 'image/png');
    assert.ok(!okResolved.imageUrl.includes('token='));

    // Workshop now uses the controlled IMAGE_GENERATE_REQUEST bridge and must never embed token= URLs.
    const chSource = readFileSync(new URL('../character/index.html', import.meta.url), 'utf8');
    assert.ok(!chSource.includes('imageGenKey'), 'workshop must not read plaintext imageGenKey');
    assert.ok(!chSource.includes('/generate?tag='), 'workshop must not build legacy tokenized /generate URLs');

    // Legacy helper in driver preserves exact historical /generate URL construction for regression reference.
    const built = sta1n.buildLegacyGenerateUrl({ tag: 'a b', token: 'tok-1', artist: 'artist:test' });
    assert.ok(built.startsWith('https://nai.sta1n.cn/generate?tag=a%20b&token=tok-1&model=nai-diffusion-4-5-full&artist=artist%3Atest&size='));
    assert.ok(built.includes('nocache=0&noise_schedule=karras'));

    // Major 3: V5 request boundaries normalize preset styles (style field or style-as-artist) and keep custom artists.
    const host = typeof globalThis.window !== 'undefined' ? globalThis.window : globalThis;
    const prevBuiltin = host.RPHubBuiltinContent;
    host.RPHubBuiltinContent = {
        imageStyleArtists: { vertical: 'VERTICAL_PRESET', r18: 'R18_PRESET', lolita25d: 'LOLI_PRESET', anime: 'ANIME_PRESET' }
    };
    try {
        for (const style of sta1n.V5_UNSUPPORTED_STYLES) {
            const bodies = [];
            const fetchImpl = async (_url, opts) => {
                bodies.push(JSON.parse(opts.body));
                return { ok: true, text: async () => '{"id":"v5-1","status":"queued"}' };
            };
            await sta1n.submit({ tag: 'cat', style, model: 'nai-diffusion-5-full' }, { key: 'tok', fetchImpl });
            assert.equal(bodies[0].artist, 'VERTICAL_PRESET', `V5 ${style} must normalize to vertical preset`);

            const legacyUrl = new URL(sta1n.buildLegacyGenerateUrl({ tag: 'cat', style, model: 'nai-diffusion-5-full' }));
            assert.equal(legacyUrl.searchParams.get('artist'), 'VERTICAL_PRESET', `legacy URL for ${style} uses vertical preset`);

            await sta1n.submit({ tag: 'cat', artist: style, model: 'nai-diffusion-5-full' }, { key: 'tok', fetchImpl });
            assert.equal(bodies[1].artist, 'VERTICAL_PRESET');

            await sta1n.submit({ tag: 'cat', style, model: 'nai-diffusion-4-5-full' }, { key: 'tok', fetchImpl });
            assert.equal(bodies[2].artist, host.RPHubBuiltinContent.imageStyleArtists[style], `V4 must not normalize ${style}`);
        }

        // Style aliases (hentai -> r18) must resolve before V5 unsupported-style filtering.
        for (const req of [{ artist: 'hentai' }, { style: 'hentai' }]) {
            const bodies = [];
            const fetchImpl = async (_url, opts) => {
                bodies.push(JSON.parse(opts.body));
                return { ok: true, text: async () => '{"id":"v5-alias","status":"queued"}' };
            };
            await sta1n.submit({ tag: 'cat', model: 'nai-diffusion-5-full', ...req }, { key: 'tok', fetchImpl });
            assert.equal(bodies[0].artist, 'VERTICAL_PRESET', 'V5 hentai alias must normalize to vertical preset');

            await sta1n.submit({ tag: 'cat', model: 'nai-diffusion-4-5-full', ...req }, { key: 'tok', fetchImpl });
            assert.equal(bodies[1].artist, 'R18_PRESET', 'V4 hentai alias must keep r18 preset');
        }
    } finally {
        if (prevBuiltin === undefined) delete host.RPHubBuiltinContent;
        else host.RPHubBuiltinContent = prevBuiltin;
    }

    // Explicit custom artist strings are preserved verbatim on V5.
    const customBodies = [];
    await sta1n.submit(
        { tag: 'cat', model: 'nai-diffusion-5-full', style: 'r18', artist: 'artist:custom, masterpiece' },
        { key: 'tok', fetchImpl: async (_url, opts) => { customBodies.push(JSON.parse(opts.body)); return { ok: true, text: async () => '{}' }; } }
    );
    assert.equal(customBodies[0].artist, 'artist:custom, masterpiece');
    const customLegacy = new URL(sta1n.buildLegacyGenerateUrl({ model: 'nai-diffusion-5-full', style: 'anime', artist: 'artist:custom, solo' }));
    assert.equal(customLegacy.searchParams.get('artist'), 'artist:custom, solo');
});

test('getResolvedRequestOrigin and sanitizeEndpointOverride strip credentials and keep relative paths', () => {
    const { getResolvedRequestOrigin, sanitizeEndpointOverride } = providers;
    assert.equal(getResolvedRequestOrigin({ baseUrl: 'https://api.example.com:8443/v1' }), 'https://api.example.com:8443');
    assert.equal(getResolvedRequestOrigin('https://sta1n.ai/v1/'), 'https://sta1n.ai');
    assert.equal(getResolvedRequestOrigin({ baseUrl: '' }), '');

    const cleaned = sanitizeEndpointOverride('https://api.example.com/v1/gen?token=secret123&foo=bar&apiKey=abc123&X-Api-Key=xyz');
    assert.ok(!cleaned.includes('secret123') && !cleaned.includes('abc123') && !cleaned.includes('xyz'));
    assert.ok(cleaned.includes('foo=bar'));
    assert.equal(sanitizeEndpointOverride('/custom/path?token=abc&keep=1'), '/custom/path?keep=1');
});

test('sta1n-nai custom-* / explicit empty baseUrl never falls back and rejects every entry point', async () => {
    const calls = [];
    const fetchImpl = async (...args) => { calls.push(args); throw new Error('should not fetch'); };

    assert.equal(sta1n.validate({ id: 'custom-1' }, 'tok').valid, false);
    assert.ok(sta1n.validate({ id: 'custom-1' }, 'tok').errors.some(e => e.includes('未配置有效 Base URL')));

    await assert.rejects(sta1n.probe({ config: { id: 'custom-abc', baseUrl: '' }, fetchImpl }), /未配置有效 Base URL/);
    await assert.rejects(sta1n.fetchBalance({ config: { baseUrl: '   ' }, key: 'tok', fetchImpl }), /未配置有效 Base URL/);
    await assert.rejects(sta1n.submit({ tag: 'cat' }, { providerId: 'custom-abc', baseUrl: '', key: 'tok', fetchImpl }), /未配置有效 Base URL/);
    await assert.rejects(sta1n.poll('job-1', { providerId: 'custom-abc', baseUrl: '', key: 'tok', fetchImpl }), /未配置有效 Base URL/);
    assert.equal(calls.length, 0);

    // Builtin preset with omitted baseUrl still uses default domain.
    const builtinCalls = [];
    await sta1n.submit({ tag: 'cat' }, {
        providerId: 'sta1n-nai',
        key: 'tok',
        fetchImpl: async (url, opts) => { builtinCalls.push(url); return { ok: true, text: async () => '{"id":"j1"}' }; }
    });
    assert.deepEqual(builtinCalls, ['https://nai.sta1n.cn/api/jobs']);
});

test('sta1n-nai preserves DEFAULT_NEGATIVE_PROMPT when negativePrompt is empty or undefined', async () => {
    const bodies = [];
    const fetchImpl = async (_url, opts) => {
        bodies.push(JSON.parse(opts.body));
        return { ok: true, text: async () => '{"id":"j"}' };
    };
    for (const negativePrompt of [undefined, '', '   ']) {
        await sta1n.submit(
            { tag: 'cat', negativePrompt },
            { key: 'tok', baseUrl: 'https://nai.sta1n.cn', config: { negativePrompt }, fetchImpl }
        );
    }
    await sta1n.submit(
        { tag: 'cat' },
        { key: 'tok', baseUrl: 'https://nai.sta1n.cn', config: { negativePrompt: '' }, fetchImpl }
    );
    for (const body of bodies) assert.equal(body.negative, sta1n.DEFAULT_NEGATIVE_PROMPT);
});

test('sta1n-ai legacy baseUrl migrates on startup and restore while preserving custom provider URLs', () => {
    const localBackup = require('../assets/js/local-backup.js');
    const openaiDriver = require('../assets/js/image-drivers/openai-images.js');
    const savedSettings = {
        imageProviderVersion: providers.IMAGE_PROVIDER_VERSION,
        imageProviderId: 'sta1n-ai',
        imageProviders: {
            'sta1n-ai': {
                id: 'sta1n-ai',
                driver: 'openai-images',
                baseUrl: 'https://sta1n.ai/v1/',
                model: 'gpt-image-1',
                params: { endpointOverride: 'https://sta1n.ai/v1/custom/images?mode=fast' }
            },
            'custom-relay': { id: 'custom-relay', driver: 'openai-images', baseUrl: 'https://sta1n.ai/v1/', model: 'gpt-image-1' }
        }
    };

    const { settingsPatch } = providers.migrateLegacyImageSettings(savedSettings);
    const migratedSlot = settingsPatch.imageProviders['sta1n-ai'];
    assert.equal(migratedSlot.baseUrl, 'https://cdn.sta1n.cn/v1');
    assert.equal(migratedSlot.params.endpointOverride, 'https://cdn.sta1n.cn/v1/custom/images?mode=fast');
    assert.equal(
        openaiDriver.normalizeEndpoint(migratedSlot).generationsUrl,
        'https://cdn.sta1n.cn/v1/custom/images?mode=fast'
    );
    assert.equal(settingsPatch.imageProviders['custom-relay'].baseUrl, 'https://sta1n.ai/v1');

    // Original source params should not be mutated in place.
    assert.equal(savedSettings.imageProviders['sta1n-ai'].params.endpointOverride, 'https://sta1n.ai/v1/custom/images?mode=fast');

    const restored = localBackup.sanitizePreferencesForBackup(savedSettings);
    assert.equal(restored.imageProviders['sta1n-ai'].baseUrl, 'https://cdn.sta1n.cn/v1');
    assert.equal(restored.imageProviders['custom-relay'].baseUrl, 'https://sta1n.ai/v1');
});

test('legacy sta1n-nai /generate avatar URL matching, token rewrite, and raster validation', () => {
    const providers = require('../assets/js/image-providers.js');
    const legacy = 'https://nai.sta1n.cn/generate?tag=1girl%2C%20smile&token=old-tok&model=nai-diffusion-4-5-full&size=%E7%AB%96%E5%9B%BE&nocache=0';

    assert.equal(providers.isLegacySta1nGenerateUrl(legacy), true);
    assert.equal(providers.isLegacySta1nGenerateUrl('https://nai.sta1n.cn/generate/?tag=cat'), true);
    assert.equal(providers.isLegacySta1nGenerateUrl('https://nai.sta1n.cn/generate?tag=cat', 'https://nai.sta1n.cn/'), true);
    // Strict single canonical HTTPS origin binding: never match custom mirrors, HTTP, or userinfo URLs.
    assert.equal(providers.isLegacySta1nGenerateUrl('https://mirror.example.com/generate?tag=cat&token=old', 'https://mirror.example.com'), false);
    assert.equal(providers.isLegacySta1nGenerateUrl(legacy, 'https://mirror.example.com'), false);
    assert.equal(providers.isLegacySta1nGenerateUrl('http://nai.sta1n.cn/generate?tag=cat&token=old'), false);
    assert.equal(providers.isLegacySta1nGenerateUrl('https://user:pass@nai.sta1n.cn/generate?tag=cat&token=old'), false);
    assert.equal(providers.isLegacySta1nGenerateUrl('https://evil.example.com/generate?tag=cat&token=old'), false);
    assert.equal(providers.isLegacySta1nGenerateUrl('https://nai.sta1n.cn/api/jobs/1/content?token=old'), false);
    assert.equal(providers.isLegacySta1nGenerateUrl('data:image/png;base64,AAAA'), false);
    // Matcher and rewriter share the same decoded, case-insensitive token-name predicate.
    assert.equal(providers.isLegacySta1nGenerateUrl('https://nai.sta1n.cn/generate?TOKEN=old'), true);
    assert.equal(providers.isLegacySta1nGenerateUrl('https://nai.sta1n.cn/generate?%74oken=old'), true);

    // Preserves original encoding of non-token params and collapses encoded/bare/duplicate token fields.
    assert.equal(
        providers.rewriteLegacySta1nGenerateToken(legacy, 'new tok&1'),
        'https://nai.sta1n.cn/generate?tag=1girl%2C%20smile&token=new%20tok%261&model=nai-diffusion-4-5-full&size=%E7%AB%96%E5%9B%BE&nocache=0'
    );
    assert.equal(
        providers.rewriteLegacySta1nGenerateToken('https://nai.sta1n.cn/generate?tag=1girl%2C%20a&%74oken=old&TOKEN=older&token', 'fresh'),
        'https://nai.sta1n.cn/generate?tag=1girl%2C%20a&token=fresh'
    );
    assert.equal(
        providers.rewriteLegacySta1nGenerateToken('https://nai.sta1n.cn/generate?tag=1girl', 'abc'),
        'https://nai.sta1n.cn/generate?tag=1girl&token=abc'
    );
    assert.equal(
        providers.rewriteLegacySta1nGenerateToken('https://nai.sta1n.cn/generate?TOKEN=old', 'fresh'),
        'https://nai.sta1n.cn/generate?token=fresh'
    );
    assert.equal(
        providers.rewriteLegacySta1nGenerateToken('https://nai.sta1n.cn/generate?%74oken=old', 'fresh'),
        'https://nai.sta1n.cn/generate?token=fresh'
    );
    assert.equal(providers.rewriteLegacySta1nGenerateToken('https://evil.example.com/generate?tag=1girl&token=old', 'abc'), '');
    assert.equal(providers.rewriteLegacySta1nGenerateToken(legacy, '   '), '');

    const pngBytes = new Uint8Array([
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0, 0, 0, 0,
        0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82
    ]);
    const truncatedPngBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0]);
    const jpgBytes = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0, 0, 0, 0xFF, 0xD9]);
    const gifBytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0x3B]);
    const webpBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
    const svgBytes = new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>');

    assert.equal(providers.detectRasterImageMime(pngBytes, 'image/png'), 'image/png');
    assert.equal(providers.detectRasterImageMime(truncatedPngBytes, 'image/png'), '');
    assert.equal(providers.detectRasterImageMime(jpgBytes, 'image/jpeg; charset=binary'), 'image/jpeg');
    assert.equal(providers.detectRasterImageMime(gifBytes, 'image/gif'), 'image/gif');
    assert.equal(providers.detectRasterImageMime(webpBytes, 'image/webp'), 'image/webp');
    assert.equal(providers.detectRasterImageMime(svgBytes, 'image/svg+xml'), '');
    assert.equal(providers.detectRasterImageMime(svgBytes, 'image/png'), '');
    assert.equal(providers.detectRasterImageMime(pngBytes, 'image/svg+xml'), '');
    assert.equal(providers.detectRasterImageMime(new Uint8Array([1, 2, 3]), 'image/png'), '');
});

test('isLikelyImageModelId & filterImageModelIds filter non-image models cleanly', () => {
    const { isLikelyImageModelId, filterImageModelIds } = providers;
    const raw = [
        'gpt-4o',
        'gpt-4.1-mini',
        'claude-sonnet-4-5',
        'deepseek-chat',
        'text-embedding-3-large',
        'whisper-1',
        'tts-1',
        'omni-moderation-latest',
        'flux-general-en',
        'flux-general-multi',
        'fal-ai/flux-general',
        'fal-ai/flux-general/image-to-image',
        'stabilityai/sd-turbo',
        'sd-v1-5',
        'stable-image-ultra',
        'wan2.6-t2i',
        'gpt-4o-image',
        'gpt-image-1',
        'gpt-image-1.5',
        'gpt-image-1-mini',
        'chatgpt-image-latest',
        'dall-e-3',
        'imagen-3.0-generate-002',
        'gemini-2.5-flash-image-preview',
        'flux-pro-1.1',
        'nano-banana-pro',
        'seedream-3.0',
        'qwen-image',
        'gpt-image-1-moderation'
    ];
    assert.equal(isLikelyImageModelId('gpt-4o'), false);
    assert.equal(isLikelyImageModelId('flux-general-en'), false);
    assert.equal(isLikelyImageModelId('flux-general-multi'), false);
    assert.equal(isLikelyImageModelId('fal-ai/flux-general'), true);
    assert.equal(isLikelyImageModelId('fal-ai/flux-general/image-to-image'), true);
    assert.equal(isLikelyImageModelId('gpt-image-1'), true);
    assert.equal(isLikelyImageModelId('gpt-image-1-moderation'), false);
    assert.deepEqual(filterImageModelIds(raw), [
        'fal-ai/flux-general',
        'fal-ai/flux-general/image-to-image',
        'stabilityai/sd-turbo',
        'sd-v1-5',
        'stable-image-ultra',
        'wan2.6-t2i',
        'gpt-4o-image',
        'gpt-image-1',
        'gpt-image-1.5',
        'gpt-image-1-mini',
        'chatgpt-image-latest',
        'dall-e-3',
        'imagen-3.0-generate-002',
        'gemini-2.5-flash-image-preview',
        'flux-pro-1.1',
        'nano-banana-pro',
        'seedream-3.0',
        'qwen-image'
    ]);
});

test('ComfyUI restore/migration ensures params is always a plain object and normalizes auto size by driver', () => {
    const comfyDefault = providers.createDefaultProviderConfig('comfyui');
    assert.deepEqual(comfyDefault.params, {});

    const comfyNullParams = providers.createDefaultProviderConfig('comfyui', { params: null });
    assert.deepEqual(comfyNullParams.params, {});

    const { settingsPatch } = providers.migrateLegacyImageSettings({
        imageProviderVersion: providers.IMAGE_PROVIDER_VERSION,
        imageProviderId: 'comfyui',
        imageProviders: {
            'comfyui': { id: 'comfyui', driver: 'comfyui', baseUrl: 'http://127.0.0.1:8188', size: 'auto' },
            'custom-comfy': { id: 'custom-comfy', driver: 'comfyui', baseUrl: 'http://127.0.0.1:8188', params: ['bad'], size: 'auto' },
            'custom-openai': { id: 'custom-openai', driver: 'openai-images', baseUrl: 'https://api.example/v1', size: 'auto' },
            'custom-aihub': { id: 'custom-aihub', driver: 'aihubmix', baseUrl: 'https://aihubmix.com/ai/v1', size: 'auto' },
            'sd-webui': { id: 'sd-webui', driver: 'sd-webui', baseUrl: 'http://127.0.0.1:7860', size: 'auto' }
        }
    });

    assert.deepEqual(settingsPatch.imageProviders['comfyui'].params, {});
    assert.equal(settingsPatch.imageProviders['comfyui'].size, '竖图');
    assert.deepEqual(settingsPatch.imageProviders['custom-comfy'].params, {});
    assert.equal(settingsPatch.imageProviders['custom-comfy'].size, '竖图');
    assert.equal(settingsPatch.imageProviders['sd-webui'].size, '竖图');
    assert.equal(settingsPatch.imageProviders['custom-openai'].size, 'auto');
    assert.equal(settingsPatch.imageProviders['custom-aihub'].size, 'auto');

    assert.equal(providers.normalizeSize('auto', 'openai-images'), 'auto');
    assert.equal(providers.normalizeSize('auto', 'aihubmix'), 'auto');
    assert.equal(providers.normalizeSize('auto', 'comfyui'), '竖图');
    assert.equal(providers.normalizeSize('auto', 'sta1n-nai'), '竖图');
    assert.equal(providers.normalizeSize('auto'), 'auto');

    // Explicit WxH or { width, height } sizes must be preserved rather than normalized to '竖图'.
    const explicitStrCfg = providers.createDefaultProviderConfig('custom-explicit-str', {
        driver: 'openai-images',
        size: '1024x1536'
    });
    assert.equal(explicitStrCfg.size, '1024x1536');

    const explicitObjCfg = providers.createDefaultProviderConfig('custom-explicit-obj', {
        driver: 'comfyui',
        size: { width: 1024, height: 1536 }
    });
    assert.deepEqual(explicitObjCfg.size, { width: 1024, height: 1536 });

    const migratedExplicit = providers.migrateLegacyImageSettings({
        imageProviderVersion: providers.IMAGE_PROVIDER_VERSION,
        imageProviderId: 'custom-explicit-str',
        imageProviders: {
            'custom-explicit-str': { id: 'custom-explicit-str', driver: 'openai-images', baseUrl: 'https://api.example/v1', size: '1408×2048' },
            'custom-explicit-obj': { id: 'custom-explicit-obj', driver: 'comfyui', baseUrl: 'http://127.0.0.1:8188', size: { width: 768, height: 1152 } }
        }
    });
    assert.equal(migratedExplicit.settingsPatch.imageProviders['custom-explicit-str'].size, '1408x2048');
    assert.deepEqual(migratedExplicit.settingsPatch.imageProviders['custom-explicit-obj'].size, { width: 768, height: 1152 });
});
