import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const providers = require('../assets/js/image-providers.js');
const localBackup = require('../assets/js/local-backup.js');
const generationApi = require('../assets/js/image-generation.js');
const novelai = require('../assets/js/image-drivers/novelai.js');
const sdWebui = require('../assets/js/image-drivers/sd-webui.js');
const openai = require('../assets/js/image-drivers/openai-images.js');

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);

test('NATURAL_STYLE_PRESETS contains valid concise style descriptions', () => {
    assert.ok(Array.isArray(providers.NATURAL_STYLE_PRESETS));
    assert.ok(providers.NATURAL_STYLE_PRESETS.length >= 5);
    const ids = new Set();
    for (const preset of providers.NATURAL_STYLE_PRESETS) {
        assert.ok(preset.id && !ids.has(preset.id));
        ids.add(preset.id);
        assert.ok(preset.label && preset.prompt);
        assert.ok(!preset.prompt.includes('::'), 'natural presets must not contain NAI numeric weights');
    }
});

test('resolveNaiStyleArtists handles presets, custom, aliases and V5 filtering', () => {
    globalThis.RPHubBuiltinContent = {
        imageStyleArtists: {
            vertical: 'vertical-artists',
            r18: '2.4::kidmo::, -2::green::, artist:foo',
            lolita25d: 'lolita-artists',
            anime: 'anime-artists',
            galgame: 'galgame-artists'
        }
    };
    try {
        assert.equal(providers.resolveNaiStyleArtists('galgame', '', 'nai-diffusion-4-5-full'), 'galgame-artists');
        assert.equal(providers.resolveNaiStyleArtists('r18', '', 'nai-diffusion-4-5-full'), '2.4::kidmo::, -2::green::, artist:foo');
        assert.equal(providers.resolveNaiStyleArtists('hentai', '', 'nai-diffusion-4-5-full'), '2.4::kidmo::, -2::green::, artist:foo');
        assert.equal(providers.resolveNaiStyleArtists('r18', '', 'nai-diffusion-5-full'), 'vertical-artists');
        assert.equal(providers.resolveNaiStyleArtists('anime', '', 'nai-diffusion-5-full'), 'vertical-artists');
        assert.equal(providers.resolveNaiStyleArtists('hentai', '', 'nai-diffusion-5-full'), 'vertical-artists');
        assert.equal(providers.resolveNaiStyleArtists('custom', 'my custom style', 'nai-diffusion-5-full'), 'my custom style');
    } finally {
        delete globalThis.RPHubBuiltinContent;
    }
});

test('convertNaiWeightsToSd converts positive weights and drops non-positive ones', () => {
    const out = providers.convertNaiWeightsToSd('2.4::kidmo::, -2::green::, 1.35::soft lighting::, anime');
    assert.equal(out, '(kidmo:2.4), (soft lighting:1.35), anime');
    assert.equal(providers.convertNaiWeightsToSd(''), '');
    assert.equal(providers.convertNaiWeightsToSd('clean anime, (masterpiece:1.2)'), 'clean anime, (masterpiece:1.2)');
});

test('convertNaiWeightsToSd handles nested weights and preserves SD/brace syntax', () => {
    assert.equal(
        providers.convertNaiWeightsToSd('1.2::outer 1.3::inner:: tail::'),
        '(outer (inner:1.3) tail:1.2)'
    );
    assert.equal(
        providers.convertNaiWeightsToSd('{{artist}}, 1.2::a 1.5::b:: c::, (tag:1.2)'),
        '{{artist}}, (a (b:1.5) c:1.2), (tag:1.2)'
    );
    assert.equal(
        providers.convertNaiWeightsToSd('1.2::outer -1::inner:: tail::'),
        '(outer tail:1.2)'
    );
    assert.equal(
        providers.convertNaiWeightsToSd('1.2::masterpiece 2024::, 2::foo::'),
        '(masterpiece 2024:1.2), (foo:2)'
    );
    assert.equal(
        providers.convertNaiWeightsToSd('1.2::outer 1.3::inner 2024:: tail::'),
        '(outer (inner 2024:1.3) tail:1.2)'
    );
});

test('legacy migration infers custom style for existing custom artists on NAI/SD slots', () => {
    const migrated = providers.migrateLegacyImageSettings({
        imageProviderVersion: 1,
        imageProviderId: 'novelai',
        imageProviders: {
            novelai: { driver: 'novelai', model: 'nai-diffusion-4-5-full', style: 'vertical', customImageArtists: 'my-nai-artists' },
            'sd-webui': { driver: 'sd-webui', baseUrl: 'http://127.0.0.1:7860', style: 'vertical', customImageArtists: 'my-sd-artists' },
            'custom-nai': { driver: 'novelai', baseUrl: 'https://nai.example', style: '', customImageArtists: 'custom-nai-artists' },
            'custom-sd': { driver: 'sd-webui', baseUrl: 'http://127.0.0.1:7860', style: 'vertical', customImageArtists: 'custom-sd-artists' },
            'custom-sta1n': { driver: 'sta1n-nai', style: 'vertical', customImageArtists: 'sta1n-custom' },
            'custom-openai': { driver: 'openai-images', baseUrl: 'https://api.example/v1', style: 'vertical', customImageArtists: 'natural style' },
            'custom-explicit': { driver: 'novelai', baseUrl: 'https://nai.example', style: 'vertical', customImageArtists: 'keep vertical', stylePresetExplicit: true }
        }
    }, {});
    const slots = migrated.settingsPatch.imageProviders;
    assert.equal(slots.novelai.style, 'custom');
    assert.equal(slots['sd-webui'].style, 'custom');
    assert.equal(slots['custom-nai'].style, 'custom');
    assert.equal(slots['custom-sd'].style, 'custom');
    assert.equal(slots['custom-sta1n'].style, 'vertical');
    assert.equal(slots['custom-openai'].style, 'vertical');
    assert.equal(slots['custom-explicit'].style, 'vertical');

    // Older (unversioned) settings carrying an existing NAI slot also migrate to custom.
    const legacy = providers.migrateLegacyImageSettings({
        imageProviders: {
            novelai: { style: 'vertical', customImageArtists: 'legacy-nai-artists' }
        }
    }, {});
    assert.equal(legacy.settingsPatch.imageProviders.novelai.style, 'custom');

    // Unversioned settings with an explicit style choice must not be rewritten to custom.
    const legacyExplicit = providers.migrateLegacyImageSettings({
        imageProviderId: 'novelai',
        imageProviders: {
            novelai: { style: 'vertical', customImageArtists: 'legacy-nai-artists', stylePresetExplicit: true },
            'sd-webui': { baseUrl: 'http://127.0.0.1:7860', style: 'vertical', customImageArtists: 'legacy-sd-artists', stylePresetExplicit: true }
        }
    }, {});
    assert.equal(legacyExplicit.settingsPatch.imageProviders.novelai.style, 'vertical');
    assert.equal(legacyExplicit.settingsPatch.imageProviders['sd-webui'].style, 'vertical');
});

test('cleared non-sta1n custom style never falls back to sta1n legacy artists', async () => {
    const legacyArtists = 'sta1n-legacy-artists';
    assert.equal(providers.resolveImageSlotCustomArtists('sta1n-nai', { customImageArtists: 'slot-artists' }, legacyArtists), 'slot-artists');
    assert.equal(providers.resolveImageSlotCustomArtists('sta1n-nai', {}, legacyArtists), legacyArtists);
    assert.equal(providers.resolveImageSlotCustomArtists('novelai', { customImageArtists: '' }, legacyArtists), '');
    assert.equal(providers.resolveImageSlotCustomArtists('sd-webui', {}, legacyArtists), '');
    assert.equal(providers.resolveImageSlotCustomArtists('custom-x', { customImageArtists: '' }, legacyArtists), '');

    globalThis.RPHubImageProviders = providers;
    const bodies = [];
    try {
        const slot = {
            id: 'custom-nai', driver: 'novelai', baseUrl: 'https://image.novelai.net',
            authType: 'bearer', model: 'nai-diffusion-4-5-full', style: 'custom', customImageArtists: ''
        };
        const service = generationApi.createImageGenerationService({
            providers: { PRESETS: providers.PRESETS, imageProviders: { 'custom-nai': slot } },
            drivers: { novelai },
            fetchImpl: async (_url, init) => {
                bodies.push(JSON.parse(init.body));
                return { ok: true, status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => PNG_BYTES.buffer.slice(0) };
            }
        });
        const customArtists = providers.resolveImageSlotCustomArtists('custom-nai', slot, legacyArtists);
        await service.generate({
            providerId: 'custom-nai',
            snapshot: { ...slot, key: 'nai-key' },
            prompt: '1girl',
            style: slot.style,
            customArtists,
            customImageArtists: customArtists
        });
        assert.equal(bodies[0].input, '1girl');
    } finally {
        delete globalThis.RPHubImageProviders;
    }
});

test('openai-images service never forwards internal NAI style keys', async () => {
    const bodies = [];
    const service = generationApi.createImageGenerationService({
        providers: {
            PRESETS: providers.PRESETS,
            imageProviders: {
                'sta1n-ai': { id: 'sta1n-ai', driver: 'openai-images', baseUrl: 'https://sta1n.ai/v1', model: 'gpt-image-1', style: 'vertical' }
            }
        },
        drivers: { 'openai-images': openai },
        fetchImpl: async (url, init) => {
            bodies.push({ url: String(url), body: JSON.parse(init.body) });
            return { ok: true, status: 200, json: async () => ({ data: [{ b64_json: Buffer.from(PNG_BYTES).toString('base64') }] }) };
        }
    });
    const slot = { id: 'sta1n-ai', driver: 'openai-images', baseUrl: 'https://sta1n.ai/v1', model: 'gpt-image-1', style: 'vertical' };
    await service.generate({ providerId: 'sta1n-ai', snapshot: { ...slot, key: 'sk-test-12345678' }, prompt: '1girl', style: 'vertical' });
    assert.equal(bodies[0].url, 'https://sta1n.ai/v1/images/generations');
    assert.equal(Object.hasOwn(bodies[0].body, 'style'), false);

    // Native OpenAI style from params.style is still forwarded, while internal values are filtered.
    await service.generate({
        providerId: 'sta1n-ai',
        snapshot: { ...slot, key: 'sk-test-12345678', params: { style: 'vivid' } },
        prompt: '1girl',
        style: 'vertical'
    });
    assert.equal(bodies[1].body.style, 'vivid');
});

test('image-generation service expands novelai/sd-webui presets and applies V5 filtering', async () => {
    globalThis.RPHubImageProviders = providers;
    globalThis.RPHubBuiltinContent = {
        imageStyleArtists: {
            vertical: 'vertical-preset',
            r18: '1.5::soft lighting::, -2::green::, detailed anime',
            galgame: 'galgame-preset'
        }
    };
    try {
        const naiBodies = [];
        const naiSlot = {
            id: 'novelai', driver: 'novelai', baseUrl: 'https://image.novelai.net',
            authType: 'bearer', model: 'nai-diffusion-4-5-full', style: 'galgame'
        };
        const naiService = generationApi.createImageGenerationService({
            providers: { PRESETS: providers.PRESETS, imageProviders: { novelai: naiSlot } },
            drivers: { novelai },
            fetchImpl: async (_url, init) => {
                naiBodies.push(JSON.parse(init.body));
                return { ok: true, status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => PNG_BYTES.buffer.slice(0) };
            }
        });
        await naiService.generate({ providerId: 'novelai', snapshot: { ...naiSlot, key: 'nai-key', style: 'galgame' }, prompt: '1girl' });
        assert.ok(naiBodies[0].input.startsWith('galgame-preset, 1girl'));
        await naiService.generate({
            providerId: 'novelai',
            snapshot: { ...naiSlot, key: 'nai-key', model: 'nai-diffusion-5-full', style: 'r18' },
            prompt: '1girl'
        });
        assert.ok(naiBodies[1].input.startsWith('vertical-preset, 1girl'));

        const sdBodies = [];
        const b64 = Buffer.from(PNG_BYTES).toString('base64');
        const sdSlot = {
            id: 'sd-webui', driver: 'sd-webui', baseUrl: 'http://127.0.0.1:7860',
            authType: 'none', model: 'nai-diffusion-4-5-full', style: 'r18'
        };
        const sdService = generationApi.createImageGenerationService({
            providers: { PRESETS: providers.PRESETS, imageProviders: { 'sd-webui': sdSlot } },
            drivers: { 'sd-webui': sdWebui },
            fetchImpl: async (_url, init) => {
                sdBodies.push(JSON.parse(init.body));
                return { ok: true, status: 200, json: async () => ({ images: [b64] }) };
            }
        });
        await sdService.generate({ providerId: 'sd-webui', snapshot: { ...sdSlot }, prompt: '1girl' });
        assert.equal(sdBodies[0].prompt, '(soft lighting:1.5), detailed anime, 1girl');
        await sdService.generate({
            providerId: 'sd-webui',
            snapshot: { ...sdSlot, model: 'nai-diffusion-5-full', style: 'r18' },
            prompt: '1girl'
        });
        assert.equal(sdBodies[1].prompt, 'vertical-preset, 1girl');
    } finally {
        delete globalThis.RPHubImageProviders;
        delete globalThis.RPHubBuiltinContent;
    }
});

test('novelai driver expands NAI preset styles and filters V5 unsupported styles', async () => {
    globalThis.RPHubImageProviders = providers;
    globalThis.RPHubBuiltinContent = {
        imageStyleArtists: {
            vertical: 'vertical-preset',
            r18: 'r18-preset',
            galgame: 'galgame-preset'
        }
    };
    const bodies = [];
    const fetchImpl = async (_url, init) => {
        bodies.push(JSON.parse(init.body));
        return { ok: true, status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => PNG_BYTES.buffer.slice(0) };
    };
    try {
        await novelai.generate(
            { model: 'nai-diffusion-4-5-full', prompt: '1girl', style: 'galgame' },
            { baseUrl: 'https://image.novelai.net', key: 'nai-key', fetchImpl }
        );
        assert.ok(bodies[0].input.startsWith('galgame-preset, 1girl'));

        await novelai.generate(
            { model: 'nai-diffusion-5-full', prompt: '1girl', style: 'r18' },
            { baseUrl: 'https://image.novelai.net', key: 'nai-key', fetchImpl }
        );
        assert.ok(bodies[1].input.startsWith('vertical-preset, 1girl'));
    } finally {
        delete globalThis.RPHubImageProviders;
        delete globalThis.RPHubBuiltinContent;
    }
});

test('sd-webui driver expands NAI preset styles and converts weights to SD syntax', async () => {
    globalThis.RPHubImageProviders = providers;
    globalThis.RPHubBuiltinContent = {
        imageStyleArtists: {
            r18: '1.5::soft lighting::, -2::green::, detailed anime'
        }
    };
    let sentBody = null;
    const b64 = Buffer.from(PNG_BYTES).toString('base64');
    const fetchImpl = async (_url, init) => {
        sentBody = JSON.parse(init.body);
        return { ok: true, status: 200, json: async () => ({ images: [b64] }) };
    };
    try {
        await sdWebui.generate(
            { prompt: '1girl', style: 'r18' },
            { baseUrl: 'http://127.0.0.1:7860', authType: 'none', fetchImpl }
        );
        assert.equal(sentBody.prompt, '(soft lighting:1.5), detailed anime, 1girl');
    } finally {
        delete globalThis.RPHubImageProviders;
        delete globalThis.RPHubBuiltinContent;
    }
});

test('local backup preserves built-in novelai/sd-webui/comfyui slots and provider selection', () => {
    const settings = {
        imageProviderId: 'novelai',
        imageProviderVersion: 1,
        imageProviders: {
            novelai: { id: 'novelai', driver: 'novelai', baseUrl: 'https://spoof.example', model: 'nai-diffusion-4-5-full', style: 'vertical' },
            'sd-webui': { id: 'sd-webui', driver: 'sd-webui', baseUrl: 'http://127.0.0.1:7860', model: 'nai-diffusion-4-5-full', style: 'r18' },
            comfyui: { id: 'comfyui', driver: 'comfyui', baseUrl: 'http://127.0.0.1:8188', model: 'nai-diffusion-4-5-full', style: 'vertical' }
        }
    };
    const sanitized = localBackup.sanitizePreferencesForBackup(settings);
    assert.equal(sanitized.imageProviderId, 'novelai');
    assert.deepEqual(Object.keys(sanitized.imageProviders).sort(), ['comfyui', 'novelai', 'sd-webui']);
    assert.equal(sanitized.imageProviders.novelai.driver, 'novelai');
    assert.equal(sanitized.imageProviders.novelai.baseUrl, 'https://image.novelai.net');
    assert.equal(sanitized.imageProviders['sd-webui'].baseUrl, 'http://127.0.0.1:7860');
    assert.equal(sanitized.imageProviders.comfyui.baseUrl, 'http://127.0.0.1:8188');

    for (const id of ['sd-webui', 'comfyui']) {
        const selected = localBackup.sanitizePreferencesForBackup({
            imageProviderId: id,
            imageProviders: { [id]: settings.imageProviders[id] }
        });
        assert.equal(selected.imageProviderId, id);
        assert.ok(selected.imageProviders[id]);
        assert.equal(selected.imageProviders[id].baseUrl, settings.imageProviders[id].baseUrl);
    }
});

test('local backup only keeps boolean stylePresetExplicit and rejects object payloads', () => {
    const sanitized = localBackup.sanitizePreferencesForBackup({
        imageProviderId: 'novelai',
        imageProviders: {
            novelai: {
                driver: 'novelai', baseUrl: 'https://image.novelai.net', style: 'vertical',
                stylePresetExplicit: { apiKey: 'leak-secret-value' }
            },
            'custom-bool': {
                driver: 'novelai', baseUrl: 'https://nai.example', style: 'vertical',
                stylePresetExplicit: true
            },
            'custom-string': {
                driver: 'novelai', baseUrl: 'https://nai.example', style: 'vertical',
                stylePresetExplicit: 'true'
            }
        }
    });
    assert.equal(Object.hasOwn(sanitized.imageProviders.novelai, 'stylePresetExplicit'), false);
    assert.equal(Object.hasOwn(sanitized.imageProviders['custom-string'], 'stylePresetExplicit'), false);
    assert.equal(sanitized.imageProviders['custom-bool'].stylePresetExplicit, true);
    assert.ok(!JSON.stringify(sanitized).includes('leak-secret-value'));
});

test('app.js V5 style normalization resolves NAI aliases such as hentai', () => {
    const appJs = readFileSync(new URL('../assets/js/app.js', import.meta.url), 'utf8');
    const watcherStart = appJs.indexOf('activeImageProviderConfig.value?.style');
    assert.ok(watcherStart >= 0);
    const watcherEnd = appJs.indexOf("{ flush: 'sync' });", watcherStart);
    const watcherSource = appJs.slice(watcherStart, watcherEnd);
    assert.ok(watcherSource.includes('RPHubImageProviders.normalizeNaiStyleKey(slot.style'));
    assert.equal(providers.normalizeNaiStyleKey('hentai', 'nai-diffusion-5-full'), 'vertical');
});

test('index.html and app.js wire shared style dropdown and natural preset buttons', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const appJs = readFileSync(new URL('../assets/js/app.js', import.meta.url), 'utf8');
    assert.ok(html.includes("activeImageProtocolDriver === 'novelai' || activeImageProtocolDriver === 'sd-webui'"));
    assert.ok(html.includes('v-for="preset in naturalStylePresets"'));
    assert.ok(html.includes('applyNaturalStylePreset'));
    assert.ok(html.includes('@update:model-value="onActiveProtocolStyleChange"'));
    assert.ok(appJs.includes('naturalStylePresets'));
    assert.ok(appJs.includes('applyNaturalStylePreset'));
    assert.ok(appJs.includes('onActiveProtocolStyleChange'));
    assert.ok(appJs.includes('resolveImageSlotCustomArtists'));
    assert.ok(appJs.includes('activeProtocolImageStyleOptions'));
});
