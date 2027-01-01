import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Responses = require('../assets/js/image-drivers/gpt-responses.js');
const OpenAIImagesDriver = require('../assets/js/image-drivers/openai-images.js');
const AIHubMixDriver = require('../assets/js/image-drivers/aihubmix.js');

const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lVnC9wAAAABJRU5ErkJggg==';

const jsonResponse = (payload, status = 200) => new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
});

const sseResponse = (b64) => {
    const blocks = [
        ['response.created', { type: 'response.created', response: { status: 'in_progress' } }],
        ['response.image_generation_call.in_progress', { type: 'response.image_generation_call.in_progress' }],
        ['response.image_generation_call.generating', { type: 'response.image_generation_call.generating' }],
        ['response.image_generation_call.partial_image', { type: 'response.image_generation_call.partial_image', partial_image_index: 0, partial_image_b64: '' }],
        ['response.output_item.done', { type: 'response.output_item.done', item: { id: 'ig_1', type: 'image_generation_call', status: 'completed', result: b64 } }],
        ['response.completed', { type: 'response.completed', response: { status: 'completed', output: [{ type: 'image_generation_call', result: b64 }] } }]
    ];
    const lines = [];
    for (const [event, data] of blocks) {
        lines.push(`event: ${event}`);
        lines.push(`data: ${JSON.stringify(data)}`);
        lines.push('');
    }
    lines.push('data: [DONE]');
    lines.push('');
    lines.push('');
    return new Response(lines.join('\n'), {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' }
    });
};

const responsesParams = (extra = {}) => ({
    gptApiMode: 'responses',
    responsesModel: 'gpt-5',
    ...extra
});

const makeContext = (params, fetchImpl) => ({
    config: {
        baseUrl: 'https://relay.example',
        model: 'gpt-image-2',
        params
    },
    key: 'sk-test',
    fetchImpl
});

test('buildImageTool keeps only supported image_generation parameters', () => {
    assert.deepEqual(Responses.buildImageTool({
        model: 'gpt-image-2',
        size: 'auto',
        quality: 'high',
        moderation: 'low',
        outputFormat: 'png',
        outputCompression: 100,
        background: 'opaque',
        n: 1
    }), {
        type: 'image_generation',
        model: 'gpt-image-2',
        size: 'auto',
        quality: 'high',
        moderation: 'low',
        output_format: 'png',
        output_compression: 100,
        background: 'opaque'
    });
    assert.deepEqual(Responses.buildImageTool({
        size: '',
        quality: 'ultra',
        moderation: 'none',
        outputFormat: 'gif',
        outputCompression: 150,
        background: 'blue',
        n: 9
    }), { type: 'image_generation' });
});

test('extractImageItemFromPayload handles stream, completed response and Images-style data', () => {
    assert.equal(
        Responses.extractImageItemFromPayload({
            type: 'response.output_item.done',
            item: { type: 'image_generation_call', result: 'abc' }
        }).b64_json,
        'abc'
    );
    assert.equal(
        Responses.extractImageItemFromPayload({
            type: 'response.completed',
            response: { output: [{ type: 'image_generation_call', result: 'def', revised_prompt: 'revised' }] }
        }).b64_json,
        'def'
    );
    assert.equal(
        Responses.extractImageItemFromPayload({ data: [{ b64_json: 'ghi' }] }).b64_json,
        'ghi'
    );
    assert.equal(Responses.extractImageItemFromPayload({ type: 'response.created' }), null);
});

test('OpenAI Images driver sends Responses request, parses SSE and reports progress', async () => {
    const requests = [];
    const progress = [];
    const result = await OpenAIImagesDriver.generate({
        model: 'gpt-image-2',
        prompt: 'Candid photo of a woman by the window.',
        size: 'auto',
        customArtists: '',
        onProgress: event => progress.push(event)
    }, makeContext(responsesParams(), async (url, init) => {
        requests.push({ url, init });
        return sseResponse(TINY_PNG_B64);
    }));

    assert.equal(result.status, 'done');
    assert.equal(result.mimeType, 'image/png');
    assert.ok(result.blob);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://relay.example/v1/responses');
    const body = JSON.parse(requests[0].init.body);
    assert.equal(body.model, 'gpt-5');
    assert.equal(body.input, 'Candid photo of a woman by the window.');
    assert.equal(body.stream, true);
    assert.equal(body.tool_choice, 'required');
    assert.equal(body.tools.length, 1);
    assert.equal(body.tools[0].type, 'image_generation');
    assert.equal(body.tools[0].model, 'gpt-image-2');
    assert.equal(body.tools[0].size, 'auto');
    assert.match(body.instructions, /成年人/);
    assert.ok(progress.length >= 2);
    assert.ok(progress.every(item => item.status === 'running'));
    assert.ok(progress.some(item => item.progress > 0));
});

test('Responses instructions can be customized or omitted', async () => {
    const make = async params => {
        let body = null;
        await OpenAIImagesDriver.generate({
            model: 'gpt-image-2',
            prompt: 'A photo.',
            size: 'auto',
            customArtists: ''
        }, makeContext(params, async (url, init) => {
            body = JSON.parse(init.body);
            return sseResponse(TINY_PNG_B64);
        }));
        return body;
    };

    const custom = await make(responsesParams({ responsesInstructions: 'You are a photographer.' }));
    assert.equal(custom.instructions, 'You are a photographer.');

    const omitted = await make(responsesParams({ responsesUseInstructions: false }));
    assert.equal(Object.hasOwn(omitted, 'instructions'), false);
});

test('Responses mode falls back to /images/generations on unsupported endpoint', async () => {
    const urls = [];
    const result = await OpenAIImagesDriver.generate({
        model: 'gpt-image-2',
        prompt: 'A photo.',
        size: 'auto',
        customArtists: ''
    }, makeContext(responsesParams(), async (url) => {
        urls.push(url);
        if (url.endsWith('/responses')) {
            return jsonResponse({ error: { message: 'Not Found' } }, 404);
        }
        return jsonResponse({ data: [{ b64_json: TINY_PNG_B64 }] });
    }));
    assert.equal(result.status, 'done');
    assert.equal(result.apiMode, 'images-fallback');
    assert.deepEqual(urls, [
        'https://relay.example/v1/responses',
        'https://relay.example/v1/images/generations'
    ]);
});

test('Responses moderation rejection is reported without fallback', async () => {
    const urls = [];
    await assert.rejects(
        OpenAIImagesDriver.generate({
            model: 'gpt-image-2',
            prompt: 'A photo.',
            size: 'auto',
            customArtists: ''
        }, makeContext(responsesParams(), async (url) => {
            urls.push(url);
            return jsonResponse({
                error: { message: 'Your request was rejected as a result of our safety system. content_policy_violation' }
            }, 400);
        })),
        /Responses 图像生成失败 \(HTTP 400\)/
    );
    assert.equal(urls.length, 1);
});

test('AIHubMix driver supports Responses mode and non-stream JSON output', async () => {
    const requests = [];
    const result = await AIHubMixDriver.generate({
        model: 'gpt-image-2',
        prompt: 'A photo.',
        size: 'auto',
        customArtists: ''
    }, {
        config: {
            baseUrl: 'https://relay.example/v1',
            model: 'gpt-image-2',
            params: responsesParams()
        },
        key: 'sk-test',
        fetchImpl: async (url, init) => {
            requests.push({ url, init });
            return jsonResponse({
                output: [{ type: 'image_generation_call', result: TINY_PNG_B64 }]
            });
        }
    });

    assert.equal(result.status, 'done');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://relay.example/v1/responses');
    const body = JSON.parse(requests[0].init.body);
    assert.equal(body.tools[0].type, 'image_generation');
    assert.equal(body.tools[0].model, 'gpt-image-2');
});

const generationRequest = { model: 'gpt-image-2', prompt: 'A photo.', size: 'auto' };

const openSse = (events, onCancel = () => {}) => new Response(new ReadableStream({
    start(controller) {
        const encoder = new TextEncoder();
        for (const event of events) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        }
    },
    cancel: onCancel
}), { headers: { 'Content-Type': 'text/event-stream' } });

for (const driver of [OpenAIImagesDriver, AIHubMixDriver]) {
    test(`${driver.id}: Responses SSE completes without waiting for EOF`, async () => {
        let cancelled = false;
        const result = await driver.generate(generationRequest, makeContext(responsesParams(), async (_url, init) => {
            assert.equal(Object.hasOwn(JSON.parse(init.body).tools[0], 'n'), false);
            return openSse([{
                type: 'response.completed',
                response: { output: [{ type: 'image_generation_call', result: TINY_PNG_B64 }] }
            }], () => { cancelled = true; });
        }));
        assert.equal(result.apiMode, 'responses');
        assert.equal(cancelled, true);
    });

    test(`${driver.id}: ambiguous or rejected Responses requests do not resubmit`, async () => {
        const failures = [
            [async () => { throw new Error('connection lost'); }, /connection lost/],
            [async () => jsonResponse({ output: [{ type: 'message', content: [
                { type: 'refusal', refusal: 'request refused' }
            ] }] }), /request refused/],
            [async () => jsonResponse({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), /max_output_tokens/],
            [async () => jsonResponse({ error: { message: 'The model does not exist' } }, 404), /model does not exist/],
            [async () => jsonResponse({ error: { message: 'Unknown parameter: tools[0].n' } }, 400), /Unknown parameter/],
            [async () => openSse([{ type: 'response.failed', response: { error: { message: 'generation rejected' } } }]), /generation rejected/]
        ];
        for (const [respond, expectedError] of failures) {
            let requests = 0;
            await assert.rejects(driver.generate(generationRequest, makeContext(responsesParams(), async (...args) => {
                requests += 1;
                return respond(...args);
            })), expectedError);
            assert.equal(requests, 1);
        }
    });

    test(`${driver.id}: waiting for SSE can be cancelled or timed out without a fallback`, async () => {
        const controller = new AbortController();
        for (const [options, expectedError] of [
            [{ signal: controller.signal }, { name: 'AbortError' }],
            [{ timeoutMs: 10 }, { code: 'timeout' }]
        ]) {
            let requests = 0;
            const promise = driver.generate({ ...generationRequest, ...options }, makeContext(responsesParams(), async () => {
                requests += 1;
                if (options.signal) setTimeout(() => controller.abort(), 0);
                return openSse([]);
            }));
            await assert.rejects(promise, expectedError);
            assert.equal(requests, 1);
        }
    });
}
