import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
globalThis.window = globalThis.window || {};
const openaiDriver = require('../assets/js/image-drivers/openai-images.js');
const aihubmixDriver = require('../assets/js/image-drivers/aihubmix.js');

function makeResponse(status, body, headers = { 'content-type': 'application/json' }) {
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: {
            get(name) {
                return headers[String(name).toLowerCase()] || null;
            }
        },
        async text() {
            return typeof body === 'string' ? body : JSON.stringify(body ?? {});
        },
        async json() {
            return typeof body === 'string' ? JSON.parse(body) : (body ?? {});
        },
        async blob() {
            if (body instanceof Blob) return body;
            const buf = Buffer.from(body?.bytes || 'image-bytes');
            return new Blob([buf], { type: headers['content-type'] || 'image/png' });
        }
    };
}

test('挂载到 window.RPHubImageDrivers 且导出统一方法', () => {
    assert.equal(globalThis.window.RPHubImageDrivers['openai-images'], openaiDriver);
    assert.equal(globalThis.window.RPHubImageDrivers['aihubmix'], aihubmixDriver);
    for (const driver of [openaiDriver, aihubmixDriver]) {
        assert.ok(driver.capabilities);
        for (const fn of ['validate', 'normalizeEndpoint', 'listModels', 'probe', 'generate']) {
            assert.equal(typeof driver[fn], 'function');
        }
    }
});

test('openai-images: Base URL 规范化与 endpointOverride', () => {
    assert.equal(
        openaiDriver.normalizeEndpoint({}).generationsUrl,
        'https://cdn.sta1n.cn/v1/images/generations'
    );
    assert.equal(
        openaiDriver.normalizeEndpoint({ baseUrl: 'https://example.com' }).generationsUrl,
        'https://example.com/v1/images/generations'
    );
    assert.equal(
        openaiDriver.normalizeEndpoint({ baseUrl: 'https://example.com/v1/' }).generationsUrl,
        'https://example.com/v1/images/generations'
    );
    assert.equal(
        openaiDriver.normalizeEndpoint({ baseUrl: 'https://example.com/v1' }).modelsUrl,
        'https://example.com/v1/models'
    );
    const ep = openaiDriver.normalizeEndpoint({
        baseUrl: 'https://example.com/v1',
        params: { endpointOverride: 'images/custom-generate' }
    });
    assert.equal(ep.generationsUrl, 'https://example.com/v1/images/custom-generate');

    const epAbs = openaiDriver.normalizeEndpoint({
        baseUrl: 'https://example.com/v1',
        params: { endpointOverride: '/custom/v2/images' }
    });
    assert.equal(epAbs.generationsUrl, 'https://example.com/custom/v2/images');
});

test('openai-images: validate 与三种鉴权模式', async () => {
    assert.equal(openaiDriver.validate({}, '').valid, false);
    assert.equal(openaiDriver.validate({ authType: 'none' }, '').valid, true);
    assert.equal(openaiDriver.validate({}, 'sk-test-12345678').valid, true);

    const key = 'sk-secret-key-abcdef';
    const cases = [
        [{}, { Authorization: `Bearer ${key}` }],
        [{ authType: 'bearer' }, { Authorization: `Bearer ${key}` }],
        [{ authType: 'api-key' }, { 'X-API-Key': key }],
        [{ authType: 'none' }, {}]
    ];
    for (const [cfg, expectedHeader] of cases) {
        let captured;
        const fetchImpl = async (url, opts) => {
            captured = { url, opts };
            return makeResponse(200, { data: [{ b64_json: Buffer.from('hello').toString('base64') }] });
        };
        const res = await openaiDriver.generate(
            { model: 'gpt-image-1', prompt: 'cat', size: '1024x1024' },
            { config: { baseUrl: 'https://custom.example/v1', ...cfg }, key, fetchImpl }
        );
        assert.equal(captured.url, 'https://custom.example/v1/images/generations');
        assert.equal(captured.opts.method, 'POST');
        for (const [hk, hv] of Object.entries(expectedHeader)) assert.equal(captured.opts.headers[hk], hv);
        if (cfg.authType === 'none') {
            assert.equal(captured.opts.headers.Authorization, undefined);
            assert.equal(captured.opts.headers['X-API-Key'], undefined);
        }
        if (cfg.authType === 'api-key') assert.equal(captured.opts.headers.Authorization, undefined);
        const sent = JSON.parse(captured.opts.body);
        assert.deepEqual(sent, { model: 'gpt-image-1', prompt: 'cat', n: 1, size: '1024x1024' });
        assert.equal(res.status, 'done');
        assert.equal(res.mimeType, 'image/png');
        assert.ok(res.blob instanceof Blob);
        assert.equal(await res.blob.text(), 'hello');
    }
});

test('openai-images: responseFormat / quality / style / extraBody 透传与尺寸预设', async () => {
    let body;
    const fetchImpl = async (_url, opts) => {
        body = JSON.parse(opts.body);
        return makeResponse(200, { data: [{ b64_json: 'aGVsbG8=' }] });
    };
    await openaiDriver.generate(
        { model: 'gpt-image-1.5', prompt: 'dog', size: '竖图' },
        {
            config: {
                params: {
                    responseFormat: 'b64_json',
                    quality: 'high',
                    style: 'vivid',
                    extraBody: { background: 'transparent', model: 'evil-override' }
                }
            },
            key: 'sk-1234567890',
            fetchImpl
        }
    );
    assert.equal(body.size, '1024x1536');
    assert.equal(body.response_format, 'b64_json');
    assert.equal(body.quality, 'high');
    assert.equal(body.style, 'vivid');
    assert.equal(body.background, 'transparent');
    assert.equal(body.model, 'gpt-image-1.5');
    assert.equal(body.n, 1);
});

test('openai-images & aihubmix: moderation 仅对 GPT 模型传递且校验 extraBody 冲突', async () => {
    const capture = async (driver, config, request = {}) => {
        let body;
        const fetchImpl = async (_url, opts) => {
            body = JSON.parse(opts.body);
            return makeResponse(200, { data: [{ b64_json: 'aGVsbG8=' }] });
        };
        await driver.generate(
            { model: 'gpt-image-1', prompt: 'cat', ...request },
            { config, key: 'sk-1234567890', fetchImpl }
        );
        return body;
    };

    const lowBody = await capture(openaiDriver, { baseUrl: 'https://api.example/v1', params: { moderation: 'low' } });
    assert.equal(lowBody.moderation, 'low');
    const autoBody = await capture(openaiDriver, { baseUrl: 'https://api.example/v1', params: { moderation: 'AUTO' } });
    assert.equal(autoBody.moderation, 'auto');
    const emptyBody = await capture(openaiDriver, { baseUrl: 'https://api.example/v1', params: { moderation: '' } });
    assert.equal('moderation' in emptyBody, false);
    const invalidBody = await capture(openaiDriver, { baseUrl: 'https://api.example/v1', params: { moderation: 'strict' } });
    assert.equal('moderation' in invalidBody, false);

    // Non-GPT models (dall-e-3, flux-pro) must not receive moderation from params/request.
    const dalleBody = await capture(openaiDriver, { baseUrl: 'https://api.example/v1', params: { moderation: 'low' } }, { model: 'dall-e-3' });
    assert.equal('moderation' in dalleBody, false);
    const fluxBody = await capture(openaiDriver, { baseUrl: 'https://api.example/v1', params: { moderation: 'low' } }, { model: 'flux-pro' });
    assert.equal('moderation' in fluxBody, false);
    const aihubFlux = await capture(aihubmixDriver, { providerId: 'aihubmix', params: { moderation: 'low' } }, { model: 'flux-pro' });
    assert.equal('moderation' in aihubFlux, false);

    // extraBody moderation validation: non-GPT models always drop moderation,
    // explicit moderation has higher priority than extraBody, and invalid extraBody cannot clobber valid explicit moderation.
    const extraNonGptOpenai = await capture(openaiDriver, { baseUrl: 'https://api.example/v1', params: { extraBody: { moderation: 'LOW' } } }, { model: 'flux-pro' });
    assert.equal('moderation' in extraNonGptOpenai, false);
    const extraNonGptDalle = await capture(openaiDriver, { baseUrl: 'https://api.example/v1', params: { extraBody: { moderation: 'auto' } } }, { model: 'dall-e-3' });
    assert.equal('moderation' in extraNonGptDalle, false);
    const extraNonGptAihub = await capture(aihubmixDriver, { providerId: 'aihubmix', params: { extraBody: { moderation: 'LOW' } } }, { model: 'flux-pro' });
    assert.equal('moderation' in extraNonGptAihub, false);

    const extraGptValid = await capture(openaiDriver, { baseUrl: 'https://api.example/v1', params: { extraBody: { moderation: 'LOW' } } }, { model: 'gpt-image-1' });
    assert.equal(extraGptValid.moderation, 'low');
    const extraGptInvalidOnly = await capture(openaiDriver, { baseUrl: 'https://api.example/v1', params: { extraBody: { moderation: 'invalid' } } }, { model: 'gpt-image-1' });
    assert.equal('moderation' in extraGptInvalidOnly, false);

    const explicitBeatsExtra = await capture(openaiDriver, { baseUrl: 'https://api.example/v1', params: { moderation: 'low', extraBody: { moderation: 'auto' } } });
    assert.equal(explicitBeatsExtra.moderation, 'low');
    const requestBeatsParamsAndExtra = await capture(openaiDriver, { baseUrl: 'https://api.example/v1', params: { moderation: 'low', extraBody: { moderation: 'low' } } }, { moderation: 'auto' });
    assert.equal(requestBeatsParamsAndExtra.moderation, 'auto');
    const extraInvalidDoesNotEraseExplicit = await capture(openaiDriver, { baseUrl: 'https://api.example/v1', params: { moderation: 'low', extraBody: { moderation: 'invalid' } } });
    assert.equal(extraInvalidDoesNotEraseExplicit.moderation, 'low');
    const aihubExtraInvalidDoesNotEraseExplicit = await capture(aihubmixDriver, { providerId: 'aihubmix', params: { moderation: 'low', extraBody: { moderation: 123 } } });
    assert.equal(aihubExtraInvalidDoesNotEraseExplicit.moderation, 'low');
    const aihubExplicitBeatsExtra = await capture(aihubmixDriver, { providerId: 'aihubmix', params: { moderation: 'low', extraBody: { moderation: 'auto' } } });
    assert.equal(aihubExplicitBeatsExtra.moderation, 'low');

    // Priority fallback: [request.moderation, params.moderation, params.extraBody?.moderation] picks first valid value.
    for (const [driver, cfgBase] of [
        [openaiDriver, { baseUrl: 'https://api.example/v1' }],
        [aihubmixDriver, { providerId: 'aihubmix' }]
    ]) {
        const invalidReqFallsBackToParams = await capture(
            driver,
            { ...cfgBase, params: { moderation: ' LOW ', extraBody: { moderation: 'auto' } } },
            { moderation: 'strict' }
        );
        assert.equal(invalidReqFallsBackToParams.moderation, 'low');

        const emptyReqFallsBackToParams = await capture(
            driver,
            { ...cfgBase, params: { moderation: 'low', extraBody: { moderation: 'auto' } } },
            { moderation: '' }
        );
        assert.equal(emptyReqFallsBackToParams.moderation, 'low');

        const invalidReqAndParamsFallsBackToExtra = await capture(
            driver,
            { ...cfgBase, params: { moderation: 'strict', extraBody: { moderation: ' AUTO ' } } },
            { moderation: 42 }
        );
        assert.equal(invalidReqAndParamsFallsBackToExtra.moderation, 'auto');

        const allInvalidDeleted = await capture(
            driver,
            { ...cfgBase, params: { moderation: 'bad', extraBody: { moderation: 'nope' } } },
            { moderation: 'invalid' }
        );
        assert.equal('moderation' in allInvalidDeleted, false);

        const nonGptAlwaysDeleted = await capture(
            driver,
            { ...cfgBase, params: { moderation: 'low', extraBody: { moderation: 'auto' } } },
            { model: 'dall-e-2', moderation: 'low' }
        );
        assert.equal('moderation' in nonGptAlwaysDeleted, false);
    }

    const aihubLow = await capture(aihubmixDriver, { providerId: 'aihubmix', params: { moderation: 'low' } });
    assert.equal(aihubLow.moderation, 'low');
    const aihubDefault = await capture(aihubmixDriver, { providerId: 'aihubmix', params: {} });
    assert.equal('moderation' in aihubDefault, false);

    // extraBody.size re-normalization per model (both drivers)
    for (const [driver, cfgBase] of [
        [openaiDriver, { baseUrl: 'https://api.example/v1' }],
        [aihubmixDriver, { providerId: 'aihubmix' }]
    ]) {
        const dalle3ExtraAuto = await capture(
            driver,
            { ...cfgBase, params: { extraBody: { size: 'auto' } } },
            { model: 'dall-e-3', size: '竖图' }
        );
        assert.equal(dalle3ExtraAuto.size, '1024x1024');
        if (driver === aihubmixDriver) assert.equal(dalle3ExtraAuto.aspect_ratio, '1:1');

        const dalle2Extra2k = await capture(
            driver,
            { ...cfgBase, params: { extraBody: { size: '2048x2048' } } },
            { model: 'dall-e-2', size: '竖图' }
        );
        assert.equal(dalle2Extra2k.size, '1024x1024');
        if (driver === aihubmixDriver) assert.equal(dalle2Extra2k.aspect_ratio, '1:1');

        const dalle3ExtraCustomLandscape = await capture(
            driver,
            { ...cfgBase, params: { extraBody: { size: '1600x900' } } },
            { model: 'dall-e-3', size: '方图' }
        );
        assert.equal(dalle3ExtraCustomLandscape.size, '1792x1024');

        const gpt1Extra2k = await capture(
            driver,
            { ...cfgBase, params: { extraBody: { size: '2048x2048' } } },
            { model: 'gpt-image-1', size: '竖图' }
        );
        assert.equal(gpt1Extra2k.size, '1024x1024');
    }

    // aihubmix size/aspect_ratio consistency (params & extraBody)
    const aihubParamsRatioConflict = await capture(
        aihubmixDriver,
        { providerId: 'aihubmix', params: { aspect_ratio: '16:9' } },
        { model: 'flux-pro', size: '1024x1024' }
    );
    assert.equal(aihubParamsRatioConflict.size, '1024x1024');
    assert.equal(aihubParamsRatioConflict.aspect_ratio, '1:1');

    const aihubLegacyExtraRatioConflict = await capture(
        aihubmixDriver,
        { providerId: 'aihubmix', params: { endpointMode: 'openai-legacy', extraBody: { aspect_ratio: '16:9' } } },
        { model: 'flux-pro', size: '1024x1024' }
    );
    assert.equal(aihubLegacyExtraRatioConflict.size, '1024x1024');
    assert.equal(aihubLegacyExtraRatioConflict.aspect_ratio, '1:1');

    // aihubmix extraBody size/aspect_ratio conflict reconciliation.
    const aihubOverrideSquare = await capture(
        aihubmixDriver,
        { providerId: 'aihubmix', params: { extraBody: { size: '1024x1024' } } },
        { model: 'gpt-image-1.5', size: '竖图' }
    );
    assert.equal(aihubOverrideSquare.size, '1024x1024');
    assert.equal(aihubOverrideSquare.aspect_ratio, '1:1');

    const aihubOverrideAuto = await capture(
        aihubmixDriver,
        { providerId: 'aihubmix', params: { extraBody: { size: 'auto' } } },
        { model: 'gpt-image-1.5', size: '竖图' }
    );
    assert.equal(aihubOverrideAuto.size, 'auto');
    assert.equal('aspect_ratio' in aihubOverrideAuto, false);

    const aihubDirectAuto = await capture(
        aihubmixDriver,
        { providerId: 'aihubmix', params: {} },
        { model: 'gpt-image-1.5', size: 'auto' }
    );
    assert.equal(aihubDirectAuto.size, 'auto');
    assert.equal('aspect_ratio' in aihubDirectAuto, false);

    const aihubConflictSquareAndRatio = await capture(
        aihubmixDriver,
        { providerId: 'aihubmix', params: { extraBody: { size: '1024x1024', aspect_ratio: '16:9' } } },
        { model: 'gpt-image-1.5', size: '竖图' }
    );
    assert.equal(aihubConflictSquareAndRatio.size, '1024x1024');
    assert.equal(aihubConflictSquareAndRatio.aspect_ratio, '1:1');

    const aihubConflictAutoAndRatio = await capture(
        aihubmixDriver,
        { providerId: 'aihubmix', params: { extraBody: { size: 'auto', aspect_ratio: '16:9' } } },
        { model: 'gpt-image-1.5', size: '竖图' }
    );
    assert.equal(aihubConflictAutoAndRatio.size, 'auto');
    assert.equal('aspect_ratio' in aihubConflictAutoAndRatio, false);

    const aihubAutoWithExtraRatio = await capture(
        aihubmixDriver,
        { providerId: 'aihubmix', params: { extraBody: { aspect_ratio: '16:9' } } },
        { model: 'gpt-image-1.5', size: 'auto' }
    );
    assert.equal(aihubAutoWithExtraRatio.size, 'auto');
    assert.equal('aspect_ratio' in aihubAutoWithExtraRatio, false);
});

test('openai-images & aihubmix: auto 比例与模型尺寸表（满足 OpenAI 4K 上限）', async () => {
    const capture = async (driver, model, size, resolution) => {
        let body;
        const fetchImpl = async (_url, opts) => {
            body = JSON.parse(opts.body);
            return makeResponse(200, { data: [{ b64_json: 'aGVsbG8=' }] });
        };
        await driver.generate(
            { model, prompt: 'cat', size },
            { config: { baseUrl: 'https://api.example/v1', params: resolution ? { resolution } : {} }, key: 'sk-1234567890', fetchImpl }
        );
        return body.size;
    };

    const assertWithinOpenAILimits = (sizeStr) => {
        const m = String(sizeStr).match(/^(\d+)x(\d+)$/);
        assert.ok(m, `expected WxH, got ${sizeStr}`);
        const w = Number(m[1]);
        const h = Number(m[2]);
        assert.ok(Math.max(w, h) <= 3840, `${sizeStr} exceeds max edge 3840`);
        assert.ok(w * h <= 8294400, `${sizeStr} (${w * h}px) exceeds max pixels 8,294,400`);
    };

    for (const driver of [openaiDriver, aihubmixDriver]) {
        // dall-e-3: no auto (falls back to 1024x1024), fixed sizes regardless of resolution tier
        for (const tier of ['1k', '2k', '4k']) {
            assert.equal(await capture(driver, 'dall-e-3', 'auto', tier), '1024x1024');
            assert.equal(await capture(driver, 'dall-e-3', '竖图', tier), '1024x1792');
            assert.equal(await capture(driver, 'dall-e-3', '横图', tier), '1792x1024');
            assert.equal(await capture(driver, 'dall-e-3', '方图', tier), '1024x1024');
        }

        // dall-e-2: no auto or 2k/4k, always 1024x1024 square
        for (const tier of ['1k', '2k', '4k']) {
            assert.equal(await capture(driver, 'dall-e-2', 'auto', tier), '1024x1024');
            assert.equal(await capture(driver, 'dall-e-2', '竖图', tier), '1024x1024');
            assert.equal(await capture(driver, 'dall-e-2', '横图', tier), '1024x1024');
            assert.equal(await capture(driver, 'dall-e-2', '方图', tier), '1024x1024');
        }

        // gpt-image-1 / gpt-image-1-mini / gpt-image-1.5: fixed 1K sizes + auto (ignore 2K/4K)
        for (const fixedGptModel of ['gpt-image-1', 'gpt-image-1-mini', 'gpt-image-1.5']) {
            assert.equal(await capture(driver, fixedGptModel, 'auto', '4k'), 'auto');
            for (const tier of ['1k', '2k', '4k']) {
                assert.equal(await capture(driver, fixedGptModel, '竖图', tier), '1024x1536');
                assert.equal(await capture(driver, fixedGptModel, '横图', tier), '1536x1024');
                assert.equal(await capture(driver, fixedGptModel, '方图', tier), '1024x1024');
            }
        }

        // gpt-image-2+ / chatgpt-image-*: auto + 1k / 2k / 4k custom tiers
        for (const gptModel of ['gpt-image-2', 'chatgpt-image-latest']) {
            assert.equal(await capture(driver, gptModel, 'auto', '4k'), 'auto');
            assert.equal(await capture(driver, gptModel, '竖图', '1k'), '1024x1536');
            assert.equal(await capture(driver, gptModel, '横图', '1k'), '1536x1024');
            assert.equal(await capture(driver, gptModel, '方图', '1k'), '1024x1024');
            assert.equal(await capture(driver, gptModel, '竖图', '2k'), '1536x2304');
            assert.equal(await capture(driver, gptModel, '横图', '2k'), '2304x1536');
            assert.equal(await capture(driver, gptModel, '方图', '2k'), '2048x2048');
            const p4k = await capture(driver, gptModel, '竖图', '4k');
            const l4k = await capture(driver, gptModel, '横图', '4k');
            const s4k = await capture(driver, gptModel, '方图', '4k');
            assert.equal(p4k, '2160x3840');
            assert.equal(l4k, '3840x2160');
            assert.equal(s4k, '2880x2880');
            assertWithinOpenAILimits(p4k);
            assertWithinOpenAILimits(l4k);
            assertWithinOpenAILimits(s4k);
        }

        // Explicit WxH strings and { width, height } objects are clamped for fixed-size models
        assert.equal(await capture(driver, 'dall-e-2', '2048x2048', '2k'), '1024x1024');
        assert.equal(await capture(driver, 'dall-e-2', '1024x1792', '1k'), '1024x1024');
        assert.equal(await capture(driver, 'dall-e-2', { width: 1600, height: 900 }, '1k'), '1024x1024');

        assert.equal(await capture(driver, 'dall-e-3', '1024x1024', '1k'), '1024x1024');
        assert.equal(await capture(driver, 'dall-e-3', '1024x1792', '1k'), '1024x1792');
        assert.equal(await capture(driver, 'dall-e-3', '1792x1024', '1k'), '1792x1024');
        assert.equal(await capture(driver, 'dall-e-3', '832x1216', '1k'), '1024x1792');
        assert.equal(await capture(driver, 'dall-e-3', '1216x832', '1k'), '1792x1024');
        assert.equal(await capture(driver, 'dall-e-3', '2048x2048', '2k'), '1024x1024');
        assert.equal(await capture(driver, 'dall-e-3', { width: 800, height: 1200 }, '1k'), '1024x1792');
        assert.equal(await capture(driver, 'dall-e-3', { width: 1600, height: 900 }, '1k'), '1792x1024');
        assert.equal(await capture(driver, 'dall-e-3', { width: 512, height: 512 }, '1k'), '1024x1024');

        for (const fixedGptModel of ['gpt-image-1', 'gpt-image-1-mini', 'gpt-image-1.5']) {
            assert.equal(await capture(driver, fixedGptModel, '1024x1024', '1k'), '1024x1024');
            assert.equal(await capture(driver, fixedGptModel, '1024x1536', '1k'), '1024x1536');
            assert.equal(await capture(driver, fixedGptModel, '1536x1024', '1k'), '1536x1024');
            assert.equal(await capture(driver, fixedGptModel, '832x1216', '1k'), '1024x1536');
            assert.equal(await capture(driver, fixedGptModel, '1216x832', '1k'), '1536x1024');
            assert.equal(await capture(driver, fixedGptModel, '2048x2048', '2k'), '1024x1024');
            assert.equal(await capture(driver, fixedGptModel, { width: 800, height: 1200 }, '1k'), '1024x1536');
            assert.equal(await capture(driver, fixedGptModel, { width: 1600, height: 900 }, '1k'), '1536x1024');
            assert.equal(await capture(driver, fixedGptModel, { width: 512, height: 512 }, '1k'), '1024x1024');
        }

        // Non-fixed models preserve explicit WxH and { width, height }
        assert.equal(await capture(driver, 'gpt-image-2', '832x1216', '1k'), '832x1216');
        assert.equal(await capture(driver, 'flux-pro', { width: 1600, height: 900 }, '1k'), '1600x900');

        // Other compatible models (flux-pro)
        assert.equal(await capture(driver, 'flux-pro', '竖图', '1k'), '832x1216');
        assert.equal(await capture(driver, 'flux-pro', '横图', '1k'), '1216x832');
        assert.equal(await capture(driver, 'flux-pro', '方图', '1k'), '1024x1024');
        assert.equal(await capture(driver, 'flux-pro', '竖图', '2k'), '1408x2048');
        assert.equal(await capture(driver, 'flux-pro', '横图', '2k'), '2048x1408');
        assert.equal(await capture(driver, 'flux-pro', '方图', '2k'), '2048x2048');
        const fp4k = await capture(driver, 'flux-pro', '竖图', '4k');
        const fl4k = await capture(driver, 'flux-pro', '横图', '4k');
        const fs4k = await capture(driver, 'flux-pro', '方图', '4k');
        assert.equal(fp4k, '2160x3840');
        assert.equal(fl4k, '3840x2160');
        assert.equal(fs4k, '2880x2880');
        assertWithinOpenAILimits(fp4k);
        assertWithinOpenAILimits(fl4k);
        assertWithinOpenAILimits(fs4k);
    }
});

test('openai-images: url 响应下载不转发 Authorization 且 CORS 失败回退 imageUrl', async () => {
    const calls = [];
    const imageBytes = new Blob([Buffer.from('PNGDATA')], { type: 'image/png' });
    const fetchImpl = async (url, opts) => {
        calls.push({ url, opts });
        if (url.endsWith('/images/generations')) {
            return makeResponse(200, { data: [{ url: 'https://cdn.example.com/out.png?sig=abc' }] });
        }
        return makeResponse(200, imageBytes, { 'content-type': 'image/png' });
    };
    const res = await openaiDriver.generate(
        { model: 'gpt-image-1', prompt: 'cat' },
        { config: { baseUrl: 'https://sta1n.ai/v1' }, key: 'sk-super-secret-token-123', fetchImpl }
    );
    assert.equal(calls.length, 2);
    assert.equal(calls[1].url, 'https://cdn.example.com/out.png?sig=abc');
    assert.equal(calls[1].opts.headers.Authorization, undefined);
    assert.equal(calls[1].opts.headers['X-API-Key'], undefined);
    assert.equal(res.status, 'done');
    assert.ok(res.blob instanceof Blob);

    // CORS / 下载失败回退
    const corsFailFetch = async (url) => {
        if (url.endsWith('/images/generations')) {
            return makeResponse(200, { data: [{ url: 'https://thirdparty.example/pic.jpg?token=secretvalue123' }] });
        }
        throw new TypeError('Failed to fetch');
    };
    const res2 = await openaiDriver.generate(
        { model: 'gpt-image-1', prompt: 'cat' },
        { config: {}, key: 'sk-super-secret-token-123', fetchImpl: corsFailFetch }
    );
    assert.equal(res2.status, 'done');
    assert.equal(res2.blob, undefined);
    assert.ok(res2.imageUrl.startsWith('https://thirdparty.example/pic.jpg'));
    assert.ok(!res2.imageUrl.includes('secretvalue123'));
});

test('openai-images: 401 / 429 / 网络异常错误脱敏', async () => {
    const key = 'sk-live-AbCdEfGh123456789';
    const unauthorized = openaiDriver.generate(
        { model: 'm', prompt: 'p' },
        {
            config: {},
            key,
            fetchImpl: async () => makeResponse(401, {
                error: { message: `Invalid API key: ${key} or Bearer ${key} see https://sta1n.ai/v1?api_key=${key}&token=tokvalue123` }
            })
        }
    );
    await assert.rejects(unauthorized, (err) => {
        assert.equal(err.status, 401);
        assert.ok(!err.message.includes(key));
        assert.ok(!err.message.includes('tokvalue123'));
        assert.ok(err.message.includes('鉴权失败'));
        return true;
    });

    const rateLimited = openaiDriver.generate(
        { model: 'm', prompt: 'p' },
        {
            config: {},
            key,
            fetchImpl: async () => makeResponse(429, { error: { message: `Rate limit exceeded for ${key}` } })
        }
    );
    await assert.rejects(rateLimited, (err) => {
        assert.equal(err.status, 429);
        assert.ok(!err.message.includes(key));
        assert.ok(err.message.includes('429'));
        return true;
    });

    const networkError = openaiDriver.generate(
        { model: 'm', prompt: 'p' },
        {
            config: {},
            key,
            fetchImpl: async () => { throw new Error(`connect timeout at https://sta1n.ai/v1/images?key=${key} with Bearer ${key}`); }
        }
    );
    await assert.rejects(networkError, (err) => {
        assert.ok(!err.message.includes(key));
        assert.ok(!err.message.includes('connect timeout at https://sta1n.ai/v1/images?key=sk-'));
        return true;
    });
});

test('openai-images: listModels 与 probe 区分可达/鉴权失败', async () => {
    const models = await openaiDriver.listModels({
        config: { baseUrl: 'https://example.com/v1' },
        key: 'sk-valid-key-12345',
        fetchImpl: async (url, opts) => {
            assert.equal(url, 'https://example.com/v1/models');
            assert.equal(opts.headers.Authorization, 'Bearer sk-valid-key-12345');
            return makeResponse(200, { data: [{ id: 'gpt-image-1' }, { id: 'dall-e-3' }, { id: '' }] });
        }
    });
    assert.deepEqual(models, ['gpt-image-1', 'dall-e-3']);

    // 404/405 -> 服务可达但无模型列表
    const noModelsProbe = await openaiDriver.probe({
        config: {},
        key: 'sk-valid-key-12345',
        fetchImpl: async () => makeResponse(404, { error: 'Not Found' })
    });
    assert.equal(noModelsProbe.ok, true);
    assert.equal(noModelsProbe.reachable, true);
    assert.equal(noModelsProbe.authFailed, false);
    assert.equal(noModelsProbe.modelsSupported, false);

    const notAllowedProbe = await openaiDriver.probe({
        config: {},
        key: 'sk-valid-key-12345',
        fetchImpl: async () => makeResponse(405, 'Method Not Allowed')
    });
    assert.equal(notAllowedProbe.ok, true);
    assert.equal(notAllowedProbe.reachable, true);

    // 401/403 -> 鉴权失败
    const authProbe = await openaiDriver.probe({
        config: {},
        key: 'sk-bad-key-123456',
        fetchImpl: async () => makeResponse(401, { error: { message: 'bad key sk-bad-key-123456' } })
    });
    assert.equal(authProbe.ok, false);
    assert.equal(authProbe.reachable, true);
    assert.equal(authProbe.authFailed, true);
    assert.equal(authProbe.status, 401);
    assert.ok(!authProbe.error.includes('sk-bad-key-123456'));

    // 网络异常 -> 不可达
    const netProbe = await openaiDriver.probe({
        config: {},
        key: 'sk-valid-key-12345',
        fetchImpl: async () => { throw new TypeError('socket hang up'); }
    });
    assert.equal(netProbe.ok, false);
    assert.equal(netProbe.reachable, false);
});

test('aihubmix: 默认统一端点与 openai-legacy 切换', async () => {
    assert.equal(
        aihubmixDriver.normalizeEndpoint({}).generationsUrl,
        'https://aihubmix.com/ai/v1/images/generations'
    );
    assert.equal(
        aihubmixDriver.normalizeEndpoint({ params: { endpointMode: 'openai-legacy' } }).generationsUrl,
        'https://aihubmix.com/v1/images/generations'
    );
    assert.equal(
        aihubmixDriver.normalizeEndpoint({ baseUrl: 'https://aihubmix.com/v1' }).generationsUrl,
        'https://aihubmix.com/v1/images/generations'
    );

    const urls = [];
    const fetchImpl = async (url, opts) => {
        urls.push({ url, body: JSON.parse(opts.body || '{}'), headers: opts.headers });
        if (url.endsWith('/models')) return makeResponse(200, { data: [{ id: 'gpt-image-1' }] });
        return makeResponse(200, { data: [{ b64_json: Buffer.from('ok').toString('base64') }] });
    };
    await aihubmixDriver.generate(
        { model: 'gpt-image-1', prompt: 'a cat', size: '832x1216' },
        { config: {}, key: 'sk-aihubmix-key-123456', fetchImpl }
    );
    await aihubmixDriver.generate(
        { model: 'gpt-image-1', prompt: 'a cat', size: '1216x832' },
        { config: { params: { endpointMode: 'openai-legacy' } }, key: 'sk-aihubmix-key-123456', fetchImpl }
    );
    await aihubmixDriver.generate(
        { model: 'gpt-image-1', prompt: 'a cat' },
        { config: { baseUrl: 'https://aihubmix.com/v1' }, key: 'sk-aihubmix-key-123456', fetchImpl }
    );
    assert.equal(urls[0].url, 'https://aihubmix.com/ai/v1/images/generations');
    assert.equal(urls[1].url, 'https://aihubmix.com/v1/images/generations');
    assert.equal(urls[2].url, 'https://aihubmix.com/v1/images/generations');
    assert.equal(urls[0].headers.Authorization, 'Bearer sk-aihubmix-key-123456');
    assert.equal(urls[0].body.aspect_ratio, '2:3');
    assert.equal(urls[1].body.aspect_ratio, undefined);

    const models = await aihubmixDriver.listModels({ config: {}, key: 'sk-aihubmix-key-123456', fetchImpl });
    assert.deepEqual(models, ['gpt-image-1']);
    assert.equal(urls[3].url, 'https://aihubmix.com/v1/models');
});

test('aihubmix: negative_prompt / seed / aspect_ratio / size 透传与 customArtists 拼接', async () => {
    let sent;
    const fetchImpl = async (_url, opts) => {
        sent = JSON.parse(opts.body);
        return makeResponse(200, { data: [{ b64_json: Buffer.from('img').toString('base64') }] });
    };
    const res = await aihubmixDriver.generate(
        {
            model: 'gpt-image-1.5',
            prompt: '1girl, solo',
            customArtists: 'artist:foo, masterpiece',
            size: '832x1216',
            negativePrompt: 'low quality, bad hands',
            seed: 42
        },
        { config: { params: { useAspectRatio: true } }, key: 'sk-key-1234567890', fetchImpl }
    );
    assert.equal(res.status, 'done');
    assert.equal(sent.prompt, 'artist:foo, masterpiece, 1girl, solo');
    assert.equal(sent.size, '1024x1536');
    assert.equal(sent.aspect_ratio, '2:3');
    assert.equal(sent.negative_prompt, 'low quality, bad hands');
    assert.equal(sent.seed, 42);
    assert.equal(sent.n, 1);

    // 显式冲突 aspectRatio 被最终 size 覆盖、非法 seed 忽略、空 negative_prompt 不传
    await aihubmixDriver.generate(
        { model: 'flux', prompt: 'landscape', size: '1024x1024', aspectRatio: '16:9', seed: 'not-a-number', negativePrompt: '   ' },
        { config: { params: { aspect_ratio: '16:9' } }, key: 'sk-key-1234567890', fetchImpl }
    );
    assert.equal(sent.size, '1024x1024');
    assert.equal(sent.aspect_ratio, '1:1');
    assert.equal('seed' in sent, false);
    assert.equal('negative_prompt' in sent, false);
});

test('aihubmix: url 下载不泄漏密钥与错误脱敏', async () => {
    const key = 'sk-aihubmix-SuperSecret98765';
    const calls = [];
    const fetchImpl = async (url, opts) => {
        calls.push({ url, opts });
        if (url.endsWith('/images/generations')) {
            return makeResponse(200, { data: [{ url: 'https://cdn.other-llm.com/img.png' }] });
        }
        return makeResponse(200, new Blob(['bytes'], { type: 'image/png' }), { 'content-type': 'image/png' });
    };
    const res = await aihubmixDriver.generate(
        { model: 'gpt-image-1', prompt: 'p' },
        { config: {}, key, fetchImpl }
    );
    assert.equal(res.status, 'done');
    assert.ok(res.blob instanceof Blob);
    assert.equal(calls[1].opts.headers.Authorization, undefined);
    assert.equal(calls[1].opts.headers['X-API-Key'], undefined);

    // 下载失败回退 URL
    const fallback = await aihubmixDriver.generate(
        { model: 'gpt-image-1', prompt: 'p' },
        {
            config: {},
            key,
            fetchImpl: async (url) => {
                if (url.endsWith('/images/generations')) return makeResponse(200, { data: [{ url: 'https://cdn.other-llm.com/img.png?api_key=abc123secret' }] });
                return makeResponse(403, 'Forbidden');
            }
        }
    );
    assert.equal(fallback.status, 'done');
    assert.ok(fallback.imageUrl.includes('https://cdn.other-llm.com/img.png'));
    assert.ok(!fallback.imageUrl.includes('abc123secret'));

    await assert.rejects(
        aihubmixDriver.generate(
            { model: 'gpt-image-1', prompt: 'p' },
            {
                config: {},
                key,
                fetchImpl: async () => makeResponse(401, { error: { message: `Invalid token ${key} (Bearer ${key})` } })
            }
        ),
        (err) => {
            assert.ok(!err.message.includes(key));
            assert.equal(err.status, 401);
            return true;
        }
    );
});

test('openai-images & aihubmix: custom-* / empty baseUrl never fall back and cross-origin endpointOverride is blocked', async () => {
    for (const driver of [openaiDriver, aihubmixDriver]) {
        const calls = [];
        const fetchImpl = async (...args) => { calls.push(args); return makeResponse(200, {}); };

        for (const cfg of [{ id: 'custom-1', driver: driver.id }, { id: 'custom-uuid', baseUrl: '' }, { baseUrl: '   ' }, { id: 'custom-1', baseUrl: 'https://ok.example/v1' }]) {
            const isEmptyCase = !cfg.baseUrl || !String(cfg.baseUrl).trim();
            if (isEmptyCase) {
                const v = driver.validate({ ...cfg, authType: 'none' });
                assert.equal(v.valid, false);
                assert.ok(v.errors.some(e => e.includes('未配置有效 Base URL')), JSON.stringify(v));
                await assert.rejects(driver.listModels({ config: cfg, fetchImpl }), /未配置有效 Base URL/);
                await assert.rejects(driver.generate({ model: 'm', prompt: 'p' }, { config: cfg, fetchImpl }), /未配置有效 Base URL/);
                const pr = await driver.probe({ config: cfg, fetchImpl });
                assert.equal(pr.ok, false);
                assert.ok(pr.error.includes('未配置有效 Base URL'));
            }
        }
        assert.equal(calls.length, 0, 'no network request should be made for invalid Base URL');

        // Cross-origin absolute endpointOverride is rejected in validate, listModels (n/a) and generate without sending keys.
        const crossCfg = {
            id: 'custom-x',
            baseUrl: 'https://api.example.com/v1',
            params: { endpointOverride: 'https://evil.example.com/collect?token=abc123&foo=1' }
        };
        assert.equal(driver.validate({ ...crossCfg, authType: 'none' }).valid, false);
        assert.ok(driver.validate({ ...crossCfg, authType: 'none' }).errors.some(e => /不同源/.test(e)));
        await assert.rejects(driver.generate({ model: 'm', prompt: 'p' }, { config: crossCfg, key: 'sk-secret-key', fetchImpl }), /不同源/);
        assert.equal(calls.length, 0, 'cross-origin override must not send any request');

        // Same-origin absolute override with token= has token stripped and succeeds.
        let requestedUrl = '';
        const okFetch = async (url) => {
            requestedUrl = url;
            return makeResponse(200, { data: [{ b64_json: 'aGVsbG8=' }] });
        };
        await driver.generate(
            { model: 'm', prompt: 'p' },
            { config: { baseUrl: 'https://api.example.com/v1', params: { endpointOverride: 'https://api.example.com/custom/gen?token=secret&keep=1' } }, key: 'sk-key', fetchImpl: okFetch }
        );
        assert.ok(!requestedUrl.includes('token=') && !requestedUrl.includes('secret'));
        assert.ok(requestedUrl.includes('keep=1'));
    }

    // Built-in presets still work without explicit baseUrl.
    assert.equal(openaiDriver.validate({}, 'sk-12345678').valid, true);
    assert.equal(aihubmixDriver.validate({}, 'sk-12345678').valid, true);
    assert.equal(openaiDriver.normalizeEndpoint({}).generationsUrl, 'https://cdn.sta1n.cn/v1/images/generations');
    assert.equal(aihubmixDriver.normalizeEndpoint({}).generationsUrl, 'https://aihubmix.com/ai/v1/images/generations');
});

test('openai-images & aihubmix: download uses original signed URL and persisted imageUrl drops credentials', async () => {
    const signed = 'https://cdn.example.com/gen/result.png?X-Amz-Signature=deadbeef123&expires=999&token=tok-secret';
    for (const driver of [openaiDriver, aihubmixDriver]) {
        const calls = [];
        const fetchImpl = async (url, opts) => {
            calls.push({ url, opts });
            if (String(url).includes('/images/generations')) {
                return makeResponse(200, { data: [{ url: signed }] });
            }
            return makeResponse(200, new Blob(['png'], { type: 'image/png' }), { 'content-type': 'image/png' });
        };
        const res = await driver.generate(
            { model: 'm', prompt: 'p' },
            { config: { baseUrl: driver.id === 'aihubmix' ? 'https://aihubmix.com/ai/v1' : 'https://sta1n.ai/v1' }, key: 'sk-top-secret-999', fetchImpl }
        );
        assert.equal(res.status, 'done');
        assert.ok(res.blob instanceof Blob);
        assert.equal(calls[1].url, signed, 'download must use original signed URL without stripping query');
        assert.equal(calls[1].opts.credentials, 'omit');
        assert.equal(calls[1].opts.headers.Authorization, undefined);
        assert.equal(calls[1].opts.headers['X-API-Key'], undefined);
        assert.ok(!JSON.stringify(res).includes('tok-secret'), 'returned imageUrl must not contain token');
        assert.ok(!res.imageUrl.includes('Signature='));

        // When download fails (CORS), fallback imageUrl must also be stripped of credentials
        const failFetch = async (url) => {
            if (String(url).includes('/images/generations')) return makeResponse(200, { data: [{ url: signed }] });
            throw new TypeError('Failed to fetch');
        };
        const fallback = await driver.generate(
            { model: 'm', prompt: 'p' },
            { config: { baseUrl: 'https://sta1n.ai/v1' }, key: 'sk-key', fetchImpl: failFetch }
        );
        assert.ok(!fallback.imageUrl.includes('tok-secret'));
        assert.ok(!fallback.imageUrl.includes('deadbeef123'));
    }
});

test('openai-images & aihubmix: 声明 imageEdit 并在传入 inputImage 时通过 FormData 调用 /images/edits', async () => {
    const sampleB64 = Buffer.from('fake-base-png').toString('base64');
    const dataUrl = `data:image/png;base64,${sampleB64}`;

    for (const driver of [openaiDriver, aihubmixDriver]) {
        assert.equal(driver.capabilities.imageEdit, true);
        const calls = [];
        const fetchImpl = async (url, opts) => {
            calls.push({ url, opts });
            return makeResponse(200, { data: [{ b64_json: Buffer.from('edited-png').toString('base64') }] });
        };
        const baseUrl = driver.id === 'aihubmix' ? 'https://aihubmix.com/v1' : 'https://api.example.com/v1';
        const res = await driver.generate(
            { model: 'gpt-image-1.5', prompt: 'refine clothing', size: '竖图', moderation: 'low', inputImage: dataUrl },
            { config: { baseUrl }, key: 'sk-edit-secret-999', fetchImpl }
        );
        assert.equal(res.status, 'done');
        assert.equal(res.apiMode, 'edits');
        assert.ok(res.blob instanceof Blob);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].url, `${baseUrl}/images/edits`);
        assert.equal(calls[0].opts.method, 'POST');
        assert.equal(calls[0].opts.headers.Authorization, 'Bearer sk-edit-secret-999');
        assert.equal(calls[0].opts.headers['Content-Type'], undefined, 'multipart boundary must be set by fetch');
        assert.ok(calls[0].opts.body instanceof FormData);
        assert.equal(calls[0].opts.body.get('model'), 'gpt-image-1.5');
        assert.equal(calls[0].opts.body.get('prompt'), 'refine clothing');
        assert.equal(calls[0].opts.body.get('n'), '1');
        assert.equal(calls[0].opts.body.get('moderation'), 'low');
        assert.equal(calls[0].opts.body.get('aspect_ratio'), null);
        const file = calls[0].opts.body.get('image');
        assert.ok(file instanceof Blob);
        assert.match(file.name, /^rphub_edit_.*\.png$/);

        // Error redaction on /images/edits
        const errFetch = async () => makeResponse(400, { error: { message: 'bad key sk-edit-secret-999' } });
        await assert.rejects(
            () => driver.generate(
                { model: 'gpt-image-1.5', prompt: 'fail', inputImage: dataUrl },
                { config: { baseUrl }, key: 'sk-edit-secret-999', fetchImpl: errFetch }
            ),
            err => {
                assert.ok(!err.message.includes('sk-edit-secret-999'));
                return true;
            }
        );
    }
});

for (const driver of [openaiDriver, aihubmixDriver]) {
    const config = { baseUrl: 'https://example.com/v1/images/generations/?x=1#test' };
    const request = { model: 'gpt-image-1', prompt: 'edit', inputImage: 'YQ==', responseFormat: 'url' };

    test(`${driver.id}: edits resolves paths independently of query and fragment`, async () => {
        for (const [endpointOverride, path] of [
            ['', '/v1/images/edits'],
            ['/proxy/images/generations/?v=2#ignore', '/proxy/images/edits?v=2'],
            ['images/edits?version=1', '/v1/images/edits?version=1'],
            ['/custom?next=/images/generations', '/v1/images/edits']
        ]) {
            let call;
            await driver.generate({ ...request, params: { endpointOverride } }, {
                config, key: 'test', fetchImpl: async (url, opts) => {
                    call = { url, opts };
                    return makeResponse(200, { data: [{ b64_json: 'YQ==' }] });
                }
            });
            assert.equal(call.url, 'https://example.com' + path);
            assert.equal(call.opts.redirect, 'error');
            assert.equal(call.opts.credentials, 'omit');
            assert.equal(call.opts.body.has('response_format'), false);
        }
    });

    test(`${driver.id}: edits rejects invalid inputs and cancellation before dispatch`, async () => {
        let calls = 0;
        const ctx = { config, key: 'test', fetchImpl: async () => { calls++; } };
        for (const inputImage of ['', '   ', 'A', 'A===', 'data:image/png,YQ==', 'data:text/plain;base64,YQ==',
            new Blob([], { type: 'image/png' }), new Blob(['x'], { type: 'text/plain' })]) {
            await assert.rejects(driver.generate({ ...request, inputImage }, ctx), /参考图/);
        }
        await assert.rejects(driver.generate({ ...request, params: { endpointOverride: '//other.example/images/generations' } }, ctx), /不同源/);
        await assert.rejects(driver.generate({ ...request, signal: AbortSignal.abort() }, ctx), { name: 'AbortError' });
        assert.equal(calls, 0);
    });

    test(`${driver.id}: edits propagates cancellation during response and image reads`, async () => {
        const abort = async () => { throw new DOMException('cancelled', 'AbortError'); };
        for (const fetchImpl of [
            abort,
            async () => ({ ok: true, json: abort }),
            async () => ({ ok: false, status: 400, text: abort }),
            async (_, opts) => opts.method === 'GET' ? abort() : makeResponse(200, { data: [{ url: 'https://example.com/image.png' }] })
        ]) {
            await assert.rejects(driver.generate(request, { config, key: 'test', fetchImpl }), { name: 'AbortError' });
        }
    });
}
