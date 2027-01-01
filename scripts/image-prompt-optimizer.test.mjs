import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Optimizer = require('../assets/js/image-prompt-optimizer.js');
const OpenAIImagesDriver = require('../assets/js/image-drivers/openai-images.js');
const AIHubMixDriver = require('../assets/js/image-drivers/aihubmix.js');
const ImageGeneration = require('../assets/js/image-generation.js');

test('stripImageTags removes image tags and normalizes whitespace', () => {
    const text = '她靠在窗边。\nimage###1girl, silver hair, by window###\n雨还在下。';
    assert.equal(Optimizer.stripImageTags(text), '她靠在窗边。 雨还在下。');
    assert.equal(Optimizer.stripImageTags('no tags here'), 'no tags here');
});

test('buildOptimizeMessages includes tag, scene, character, style and negative context', () => {
    const messages = Optimizer.buildOptimizeMessages({
        tag: 'image###1girl, silver hair, black dress, sitting on bed###',
        scene: '她坐在床边，窗外下着雨。\nimage###1girl, silver hair###',
        characterName: '紅葉',
        style: 'soft cinematic lighting',
        negativePrompt: 'bad hands, blurry'
    });
    assert.equal(messages.length, 2);
    assert.equal(messages[0].role, 'system');
    assert.equal(messages[1].role, 'user');
    assert.match(messages[0].content, /先写场景与环境/);
    assert.match(messages[0].content, /NSFW/);
    assert.match(messages[0].content, /薄纱/);
    assert.match(messages[0].content, /不要写 Avoid 清单/);
    assert.match(messages[1].content, /1girl, silver hair, black dress, sitting on bed/);
    assert.doesNotMatch(messages[1].content, /image###/);
    assert.match(messages[1].content, /她坐在床边，窗外下着雨。/);
    assert.match(messages[1].content, /<character_name>\n紅葉/);
    assert.match(messages[1].content, /<style_hint>\nsoft cinematic lighting/);
    assert.match(messages[1].content, /<avoid>\nbad hands, blurry/);
});

test('extractOptimizedPrompt accepts plain text, fenced blocks, JSON and labeled output', () => {
    assert.equal(
        Optimizer.extractOptimizedPrompt('Candid photo of a woman by the window at night.'),
        'Candid photo of a woman by the window at night.'
    );
    assert.equal(
        Optimizer.extractOptimizedPrompt('```text\nCandid photo by the window.\n```'),
        'Candid photo by the window.'
    );
    assert.equal(
        Optimizer.extractOptimizedPrompt('{"prompt":"Candid photo by the window."}'),
        'Candid photo by the window.'
    );
    assert.equal(
        Optimizer.extractOptimizedPrompt('Prompt: "Candid photo by the window."'),
        'Candid photo by the window.'
    );
    assert.equal(
        Optimizer.extractOptimizedPrompt('<think>some reasoning</think>最终：a woman by the window'),
        '最终：a woman by the window'
    );
    assert.equal(Optimizer.extractOptimizedPrompt('<think>unclosed reasoning'), '');
    assert.equal(Optimizer.extractOptimizedPrompt('<cot>unclosed reasoning'), '');
    assert.equal(Optimizer.extractOptimizedPrompt('{"prompt":42}'), '');
    assert.equal(Optimizer.extractOptimizedPrompt('["a","b"]'), '');
    assert.equal(Optimizer.extractOptimizedPrompt('   '), '');
});

test('appendAvoidClause merges user negative terms with defaults and existing model clause', () => {
    const merged = Optimizer.appendAvoidClause('Candid photo by the window.', 'bad hands, blurry face');
    assert.match(merged, /^Candid photo by the window\. Avoid: bad hands, blurry face, deformed hands/);
    assert.match(merged, /extra fingers/);
    assert.equal(merged.match(/blurry face/gi)?.length, 1);

    const mergedExisting = Optimizer.appendAvoidClause('Candid photo. Avoid: text, watermark, extra lamp.', 'bad hands, watermark');
    assert.match(mergedExisting, /^Candid photo\. Avoid: bad hands, watermark, text, extra lamp, deformed hands/);
    assert.equal(mergedExisting.match(/Avoid:/gi)?.length, 1);
    assert.equal(mergedExisting.match(/watermark/gi)?.length, 1);
});

test('optimizeImagePrompt rewrites via chatCompletion and appends avoid terms', async () => {
    const calls = [];
    const result = await Optimizer.optimizeImagePrompt({
        tag: '1girl, silver hair, sitting on bed',
        scene: '她坐在床边。',
        characterName: '紅葉',
        style: 'soft light',
        negativePrompt: 'bad hands'
    }, {
        chatCompletion: async request => {
            calls.push(request);
            return { content: 'Candid photograph of a young woman with silver hair sitting on a bed, soft window light.' };
        }
    });
    assert.equal(result.optimized, true);
    assert.match(result.prompt, /^Candid photograph of a young woman with silver hair/);
    assert.match(result.prompt, /Avoid: bad hands, deformed hands/);
    assert.equal(result.originalPrompt, '1girl, silver hair, sitting on bed');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].stream, false);
    assert.ok(Array.isArray(calls[0].messages));
    assert.ok(calls[0].signal instanceof AbortSignal);
});

test('optimizeImagePrompt falls back to the original tag on chat error, empty content or missing callback', async () => {
    const errorResult = await Optimizer.optimizeImagePrompt({ tag: '1girl, silver hair' }, {
        chatCompletion: async () => { throw new Error('chat down'); }
    });
    assert.equal(errorResult.optimized, false);
    assert.equal(errorResult.prompt, '1girl, silver hair');
    assert.match(errorResult.reason, /chat down/);

    const emptyResult = await Optimizer.optimizeImagePrompt({ tag: '1girl, silver hair' }, {
        chatCompletion: async () => ({ content: '  ```\n```  ' })
    });
    assert.equal(emptyResult.optimized, false);
    assert.equal(emptyResult.prompt, '1girl, silver hair');
    assert.equal(emptyResult.reason, 'empty_response');

    const noCallback = await Optimizer.optimizeImagePrompt({ tag: '1girl, silver hair' }, {});
    assert.equal(noCallback.optimized, false);
    assert.equal(noCallback.prompt, '1girl, silver hair');
    assert.equal(noCallback.reason, 'chat_completion_unavailable');
});

test('optimizeImagePrompt times out, aborts, and handles empty tags', async () => {
    const timedOut = await Optimizer.optimizeImagePrompt({ tag: '1girl, silver hair' }, {
        timeoutMs: 20,
        chatCompletion: ({ signal }) => new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
        })
    });
    assert.equal(timedOut.optimized, false);
    assert.equal(timedOut.prompt, '1girl, silver hair');
    assert.equal(timedOut.reason, 'timeout');
    assert.equal(timedOut.aborted, true);

    const hanging = await Optimizer.optimizeImagePrompt({ tag: '1girl, silver hair' }, {
        timeoutMs: 20,
        // 即使底层客户端忽略 abort 信号，超时也必须让生图回退原标签。
        chatCompletion: () => new Promise(() => { })
    });
    assert.equal(hanging.optimized, false);
    assert.equal(hanging.prompt, '1girl, silver hair');
    assert.equal(hanging.reason, 'timeout');

    const external = new AbortController();
    external.abort();
    let abortedCalled = false;
    const aborted = await Optimizer.optimizeImagePrompt({ tag: '1girl, silver hair' }, {
        signal: external.signal,
        chatCompletion: async () => {
            abortedCalled = true;
            return { content: 'should not run' };
        }
    });
    assert.equal(aborted.optimized, false);
    assert.equal(aborted.reason, 'aborted');
    assert.equal(aborted.aborted, true);
    assert.equal(abortedCalled, false);

    const emptyTag = await Optimizer.optimizeImagePrompt({ tag: ' image### ' }, {
        chatCompletion: async () => ({ content: 'x' })
    });
    assert.equal(emptyTag.prompt, '');
    assert.equal(emptyTag.optimized, false);
    assert.equal(emptyTag.reason, 'empty_tag');
});

test('GPT image drivers expose isGptImageModel for optimizer gating', () => {
    for (const driver of [OpenAIImagesDriver, AIHubMixDriver]) {
        assert.equal(driver.capabilities.promptOptimization, true);
        assert.equal(typeof driver.isGptImageModel, 'function');
        assert.equal(driver.isGptImageModel('gpt-image-2'), true);
        assert.equal(driver.isGptImageModel('chatgpt-image-latest'), true);
        assert.equal(driver.isGptImageModel('gpt-image-1.5'), true);
        assert.equal(driver.isGptImageModel('dall-e-3'), false);
        assert.equal(driver.isGptImageModel('flux-pro'), false);
        assert.equal(driver.isGptImageModel(''), false);
    }
});

test('isPolicyBlockedError distinguishes moderation blocks from non-policy failures', () => {
    assert.equal(Optimizer.isPolicyBlockedError({ error: 'Your request was rejected as a result of our safety system.' }), true);
    assert.equal(Optimizer.isPolicyBlockedError({ error: 'HTTP 400: content_policy_violation', httpStatus: 400, code: 'http_error' }), true);
    assert.equal(Optimizer.isPolicyBlockedError({ error: 'This prompt may violate our usage policies.' }), true);
    assert.equal(Optimizer.isPolicyBlockedError({ error: '请求被内容审核拦截' }), true);
    assert.equal(Optimizer.isPolicyBlockedError({ error: 'unknown failure', policyBlocked: true }), true);

    assert.equal(Optimizer.isPolicyBlockedError({ error: 'connect ECONNREFUSED 127.0.0.1:8080', httpStatus: 0, code: 'http_error' }), false);
    assert.equal(Optimizer.isPolicyBlockedError({ error: 'Connection refused by upstream' }), false);
    assert.equal(Optimizer.isPolicyBlockedError({ error: 'invalid parameter rejected', httpStatus: 400, code: 'http_error' }), false);
    assert.equal(Optimizer.isPolicyBlockedError({ error: 'region restricted or IP blocked', httpStatus: 400, code: 'http_error' }), false);
    assert.equal(Optimizer.isPolicyBlockedError({ error: 'safety check unavailable', httpStatus: 502, code: 'http_error' }), false);
    assert.equal(Optimizer.isPolicyBlockedError({ error: 'moderation service down', httpStatus: 503, code: 'http_error' }), false);
    assert.equal(Optimizer.isPolicyBlockedError({ error: 'content policy', httpStatus: 401, code: 'auth_error' }), false);
    assert.equal(Optimizer.isPolicyBlockedError({ error: 'safety block', httpStatus: 403, code: 'auth_error' }), false);
    assert.equal(Optimizer.isPolicyBlockedError({ error: 'rate limit exceeded', httpStatus: 429, code: 'rate_limit' }), false);
    assert.equal(Optimizer.isPolicyBlockedError({ error: 'not found', httpStatus: 404, code: 'http_error' }), false);
    assert.equal(Optimizer.isPolicyBlockedError({ error: 'policy rejected', code: 'ABORTED' }), false);
    assert.equal(Optimizer.isPolicyBlockedError({ error: 'network error', code: 'network_error' }), false);
    assert.equal(Optimizer.isPolicyBlockedError({ error: 'internal server error', httpStatus: 500, code: 'http_error' }), false);
    assert.equal(Optimizer.isPolicyBlockedError(null), false);
});

test('buildDowngradeRewriteMessages escalates downgrade level and includes rejection context', () => {
    const level1 = Optimizer.buildDowngradeRewriteMessages({
        tag: '1girl, bed, soft light',
        previousPrompt: 'A woman in sheer clothes on a bed.',
        rejectionReason: 'safety system rejected',
        level: 1,
        scene: '夜雨窗边',
        characterName: '紅葉',
        style: 'cinematic photo'
    });
    const level3 = Optimizer.buildDowngradeRewriteMessages({
        tag: '1girl, bed, soft light',
        previousPrompt: 'A woman in sheer clothes on a bed.',
        rejectionReason: 'safety system rejected',
        level: 9
    });
    assert.match(level1[0].content, /降级强度 1/);
    assert.match(level1[1].content, /<downgrade_level>1\/3<\/downgrade_level>/);
    assert.match(level1[1].content, /safety system rejected/);
    assert.match(level1[1].content, /A woman in sheer clothes on a bed\./);
    assert.match(level3[0].content, /降级强度 3/);
    assert.match(level3[1].content, /<downgrade_level>3\/3<\/downgrade_level>/);
});

test('rewritePromptForModeration rewrites safely and rejects unchanged prompts', async () => {
    const calls = [];
    const ok = await Optimizer.rewritePromptForModeration({
        tag: '1girl, bed, rain',
        previousPrompt: 'A woman resting on a bed in soft light. Avoid: text, watermark.',
        rejectionReason: 'content_policy_violation',
        level: 2,
        negativePrompt: 'blurry face'
    }, {
        chatCompletion: async request => {
            calls.push(request);
            return { content: 'Wide cinematic shot of a quiet rainy bedroom at dusk, a woman standing by the window in a long coat.' };
        }
    });
    assert.equal(ok.rewritten, true);
    assert.equal(ok.level, 2);
    assert.match(ok.prompt, /^Wide cinematic shot/);
    assert.match(ok.prompt, /Avoid: blurry face/);
    assert.equal(calls.length, 1);

    const unchanged = await Optimizer.rewritePromptForModeration({
        tag: '1girl, bed, rain',
        previousPrompt: 'A woman resting on a bed in soft light. Avoid: text.',
        rejectionReason: 'content_policy_violation',
        level: 1
    }, {
        chatCompletion: async () => ({ content: 'a woman resting on a bed in soft light!' })
    });
    assert.equal(unchanged.rewritten, false);
    assert.equal(unchanged.reason, 'unchanged_prompt');
    assert.equal(unchanged.prompt, '');

    const repeated = await Optimizer.rewritePromptForModeration({
        tag: '1girl, bed, rain',
        previousPrompt: 'Attempt two prompt.',
        triedPrompts: ['Attempt one prompt. Avoid: watermark.'],
        level: 2
    }, {
        chatCompletion: async () => ({ content: 'Attempt one prompt.' })
    });
    assert.equal(repeated.rewritten, false);
    assert.equal(repeated.reason, 'unchanged_prompt');

    const bangAvoid = await Optimizer.rewritePromptForModeration({
        tag: '1girl, storm, sea',
        previousPrompt: 'Storm over the sea! Avoid: text, watermark.',
        level: 2
    }, {
        chatCompletion: async () => ({ content: 'Storm over the sea!' })
    });
    assert.equal(bangAvoid.rewritten, false);
    assert.equal(bangAvoid.reason, 'unchanged_prompt');

    const stringTried = await Optimizer.rewritePromptForModeration({
        tag: '1girl, rain',
        previousPrompt: 'Old prompt.',
        triedPrompts: 'a',
        level: 2
    }, {
        chatCompletion: async () => ({ content: 'a' })
    });
    assert.equal(stringTried.rewritten, true);
});

test('rewritePromptForModeration handles abort, timeout and missing callback', async () => {
    const noCallback = await Optimizer.rewritePromptForModeration({ level: 1 }, {});
    assert.equal(noCallback.rewritten, false);
    assert.equal(noCallback.reason, 'chat_completion_unavailable');

    const controller = new AbortController();
    controller.abort();
    const aborted = await Optimizer.rewritePromptForModeration({ level: 1 }, {
        signal: controller.signal,
        chatCompletion: async () => ({ content: 'never' })
    });
    assert.equal(aborted.rewritten, false);
    assert.equal(aborted.aborted, true);
    assert.equal(aborted.reason, 'aborted');

    const timedOut = await Optimizer.rewritePromptForModeration({ level: 1 }, {
        timeoutMs: 20,
        chatCompletion: () => new Promise(() => { })
    });
    assert.equal(timedOut.rewritten, false);
    assert.equal(timedOut.aborted, true);
    assert.equal(timedOut.reason, 'timeout');
});

test('imageGenerationService preserves httpStatus, code and policyBlocked on failure', async () => {
    const fakeDriver = {
        id: 'mock-gpt',
        capabilities: { protocol: 'sync' },
        generate: async () => {
            const error = new Error('content_policy_violation');
            error.status = 400;
            error.code = 'http_error';
            error.policyBlocked = true;
            throw error;
        }
    };
    const service = ImageGeneration.createImageGenerationService({
        drivers: { 'mock-gpt': fakeDriver },
        getProviderConfig: () => ({ id: 'mock-gpt', driver: 'mock-gpt', baseUrl: 'https://example.com', key: 'secret-key' })
    });
    const record = await service.generate({
        providerId: 'mock-gpt',
        fresh: true,
        prompt: 'test prompt'
    });
    assert.equal(record.status, 'failed');
    assert.equal(record.httpStatus, 400);
    assert.equal(record.code, 'http_error');
    assert.equal(record.policyBlocked, true);
    assert.equal(Optimizer.isPolicyBlockedError(record), true);
});

test('Responses drivers preserve network_error code so ECONNREFUSED is not misclassified as moderation', async () => {
    for (const driver of [OpenAIImagesDriver, AIHubMixDriver]) {
        await assert.rejects(
            () => driver.generate(
                { prompt: 'quiet room', model: 'gpt-image-1.5', params: { gptApiMode: 'responses', responsesModel: 'gpt-5' } },
                {
                    config: { baseUrl: 'https://relay.example.com/v1', model: 'gpt-image-1.5' },
                    key: 'sk-test',
                    fetchImpl: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:443'); }
                }
            ),
            error => {
                assert.equal(error.code, 'network_error');
                assert.equal(Optimizer.isPolicyBlockedError(error), false);
                return true;
            }
        );
    }
});
