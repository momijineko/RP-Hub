import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const comfyuiDriver = require('../assets/js/image-drivers/comfyui.js');
const ImageGeneration = require('../assets/js/image-generation.js');
const { createImageGenerationService } = ImageGeneration;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function sampleWorkflow() {
    return {
        '1': {
            class_type: 'CheckpointLoaderSimple',
            inputs: { ckpt_name: 'default.safetensors' },
            _meta: { title: 'Load Checkpoint' }
        },
        '2': {
            class_type: 'CLIPTextEncode',
            inputs: { text: 'masterpiece', clip: ['1', 1] },
            _meta: { title: 'Positive Prompt' }
        },
        '3': {
            class_type: 'CLIPTextEncode',
            inputs: { text: 'lowres', clip: ['1', 1] },
            _meta: { title: 'Negative Prompt' }
        },
        '4': {
            class_type: 'EmptySD3LatentImage',
            inputs: { width: 1024, height: 1024, batch_size: 1 }
        },
        '5': {
            class_type: 'KSampler',
            inputs: { seed: 123, steps: 20, cfg: 7, model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0] }
        },
        '6': {
            class_type: 'SaveImage',
            inputs: { filename_prefix: 'RP', images: ['5', 0] }
        }
    };
}

const baseMapping = {
    positiveNodeId: '2',
    positiveField: 'text',
    negativeNodeId: '3',
    negativeField: 'text',
    widthNodeId: '4',
    widthField: 'width',
    heightNodeId: '4',
    heightField: 'height',
    seedNodeId: '5',
    seedField: 'seed',
    modelNodeId: '1',
    modelField: 'ckpt_name'
};

function jsonResponse(body, init = {}) {
    const status = init.status || 200;
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? (init.contentType || 'application/json') : null) },
        json: async () => body,
        text: async () => JSON.stringify(body),
        blob: async () => body
    };
}

test('挂载到 window.RPHubImageDrivers[comfyui] 并暴露所需能力与接口', () => {
    assert.equal(globalThis.RPHubImageDrivers.comfyui, comfyuiDriver);
    assert.equal(comfyuiDriver.id, 'comfyui');
    assert.deepEqual({ ...comfyuiDriver.capabilities }, {
        asyncJobs: true,
        balance: false,
        styles: false,
        negativePrompt: true,
        modelsFetch: true,
        workflow: true,
        imageEdit: true
    });
    for (const method of ['parseWorkflowJson', 'inspectWorkflowNodes', 'applyWorkflowMapping', 'probe', 'listModels', 'validate', 'submit', 'poll', 'resolveImage']) {
        assert.equal(typeof comfyuiDriver[method], 'function', `缺少方法 ${method}`);
    }
});

test('parseWorkflowJson 接受纯 JSON 字符串与对象并返回深拷贝', () => {
    const raw = sampleWorkflow();
    const fromObj = comfyuiDriver.parseWorkflowJson(raw);
    assert.notEqual(fromObj, raw);
    assert.deepEqual(fromObj, raw);
    const fromStr = comfyuiDriver.parseWorkflowJson(JSON.stringify(raw));
    assert.deepEqual(fromStr, raw);
});

test('parseWorkflowJson 拒绝非纯对象、缺失 class_type/inputs、原型污染与超大输入', () => {
    assert.throws(() => comfyuiDriver.parseWorkflowJson(''), /解析失败/);
    assert.throws(() => comfyuiDriver.parseWorkflowJson('{bad json'), /解析失败/);
    assert.throws(() => comfyuiDriver.parseWorkflowJson(null), /纯 JSON 对象/);
    assert.throws(() => comfyuiDriver.parseWorkflowJson([]), /纯 JSON 对象/);
    assert.throws(() => comfyuiDriver.parseWorkflowJson('[]'), /纯 JSON 对象/);
    assert.throws(() => comfyuiDriver.parseWorkflowJson(new Date()), /纯 JSON 对象/);
    assert.throws(() => comfyuiDriver.parseWorkflowJson({ '1': { inputs: {} } }), /class_type/);
    assert.throws(() => comfyuiDriver.parseWorkflowJson({ '1': { class_type: 'KSampler' } }), /inputs/);
    assert.throws(() => comfyuiDriver.parseWorkflowJson({ '1': { class_type: 123, inputs: {} } }), /class_type/);
    assert.throws(() => comfyuiDriver.parseWorkflowJson({ '1': null }), /必须是对象/);

    // 原始 JSON 字符串中的 __proto__ 键不能被污染到全局原型
    const pollutedRaw = '{"__proto__": {"polluted": true}, "1": {"class_type": "SaveImage", "inputs": {}}}';
    assert.throws(() => comfyuiDriver.parseWorkflowJson(pollutedRaw), /原型污染|非法节点 ID/);
    assert.equal({}.polluted, undefined);
    const constructorPolluted = JSON.stringify({
        '1': { class_type: 'SaveImage', inputs: JSON.parse('{"constructor": {"prototype": {"x": 1}}}') }
    });
    assert.throws(() => comfyuiDriver.parseWorkflowJson(constructorPolluted), /原型污染/);
    const prototypeInNode = '{"1": {"class_type": "X", "inputs": {"prototype": {}}}}';
    assert.throws(() => comfyuiDriver.parseWorkflowJson(prototypeInNode), /原型污染/);

    const huge = JSON.stringify({ '1': { class_type: 'SaveImage', inputs: { text: 'a'.repeat(comfyuiDriver.MAX_WORKFLOW_BYTES + 16) } } });
    assert.throws(() => comfyuiDriver.parseWorkflowJson(huge), /大小上限/);
    const deeplyNested = { '1': { class_type: 'X', inputs: {} } };
    let cursor = deeplyNested['1'].inputs;
    for (let i = 0; i < 200; i++) {
        cursor.next = {};
        cursor = cursor.next;
    }
    assert.throws(() => comfyuiDriver.parseWorkflowJson(deeplyNested), /嵌套层级过深/);
});

test('parseWorkflowJson 拒绝 getter/setter 且不执行，拒绝非 JSON 值与超大对象', () => {
    let getterCalled = false;
    const withGetter = { '1': { class_type: 'SaveImage', inputs: {} } };
    Object.defineProperty(withGetter['1'].inputs, 'text', {
        enumerable: true,
        get() { getterCalled = true; return 'leak'; }
    });
    assert.throws(() => comfyuiDriver.parseWorkflowJson(withGetter), /访问器|getter/i);
    assert.equal(getterCalled, false);

    const withSetter = { '1': { class_type: 'SaveImage', inputs: {} } };
    Object.defineProperty(withSetter['1'].inputs, 'text', {
        enumerable: true,
        get() { return 'x'; },
        set(_) {}
    });
    assert.throws(() => comfyuiDriver.parseWorkflowJson(withSetter), /访问器|getter/i);

    const withUndefined = { '1': { class_type: 'SaveImage', inputs: { text: undefined } } };
    assert.throws(() => comfyuiDriver.parseWorkflowJson(withUndefined), /非 JSON/);
    const withFunction = { '1': { class_type: 'SaveImage', inputs: { fn: () => 1 } } };
    assert.throws(() => comfyuiDriver.parseWorkflowJson(withFunction), /非 JSON/);
    const withSymbol = { '1': { class_type: 'SaveImage', inputs: { sym: Symbol('x') } } };
    assert.throws(() => comfyuiDriver.parseWorkflowJson(withSymbol), /非 JSON/);
    const withBigInt = { '1': { class_type: 'SaveImage', inputs: { n: 1n } } };
    assert.throws(() => comfyuiDriver.parseWorkflowJson(withBigInt), /非 JSON/);
    for (const bad of [NaN, Infinity, -Infinity]) {
        const wf = { '1': { class_type: 'SaveImage', inputs: { n: bad } } };
        assert.throws(() => comfyuiDriver.parseWorkflowJson(wf), /非有限数值/);
    }
    const arrayWithUndefined = { '1': { class_type: 'SaveImage', inputs: { list: [undefined] } } };
    assert.throws(() => comfyuiDriver.parseWorkflowJson(arrayWithUndefined), /非 JSON/);

    const hugeObj = { '1': { class_type: 'SaveImage', inputs: { text: 'a'.repeat(comfyuiDriver.MAX_WORKFLOW_BYTES + 16) } } };
    assert.throws(() => comfyuiDriver.parseWorkflowJson(hugeObj), /大小上限/);
});

test('inspectWorkflowNodes 自动识别常见节点并给出建议映射', () => {
    const info = comfyuiDriver.inspectWorkflowNodes(sampleWorkflow());
    assert.equal(info.nodeCount, 6);
    assert.deepEqual(info.byClass.CLIPTextEncode, ['2', '3']);
    assert.deepEqual(info.byClass.EmptySD3LatentImage, ['4']);
    assert.deepEqual(info.byClass.KSampler, ['5']);
    assert.deepEqual(info.byClass.CheckpointLoaderSimple, ['1']);
    assert.deepEqual(info.suggestions, baseMapping);
});

test('applyWorkflowMapping 深拷贝后写入且不修改原模板', () => {
    const template = sampleWorkflow();
    const snapshot = JSON.parse(JSON.stringify(template));
    const mapped = comfyuiDriver.applyWorkflowMapping(template, baseMapping, {
        prompt: 'a cat in space',
        negativePrompt: 'blurry',
        width: 832,
        height: '1216',
        seed: 42,
        model: 'anime.safetensors'
    });
    assert.deepEqual(template, snapshot, '原模板不应被修改');
    assert.equal(mapped['2'].inputs.text, 'a cat in space');
    assert.equal(mapped['3'].inputs.text, 'blurry');
    assert.equal(mapped['4'].inputs.width, 832);
    assert.equal(mapped['4'].inputs.height, 1216);
    assert.equal(mapped['5'].inputs.seed, 42);
    assert.equal(mapped['1'].inputs.ckpt_name, 'anime.safetensors');
    assert.equal(template['2'].inputs.text, 'masterpiece');

    // 显式映射也可通过 positive / negative 字段传值，并拒绝危险字段名
    const mapped2 = comfyuiDriver.applyWorkflowMapping(template, { positiveNodeId: '2', positiveField: 'text' }, { positive: 'dog' });
    assert.equal(mapped2['2'].inputs.text, 'dog');
    assert.throws(
        () => comfyuiDriver.applyWorkflowMapping(template, { positiveNodeId: '2', positiveField: '__proto__' }, { positive: 'x' }),
        /不允许的键名/
    );
    assert.throws(
        () => comfyuiDriver.applyWorkflowMapping(template, { positiveNodeId: 'missing', positiveField: 'text' }, { positive: 'x' }),
        /节点不存在/
    );
});

test('空 baseUrl 一律拒绝，绝不回退到默认域名', async () => {
    assert.equal(comfyuiDriver.validate({ baseUrl: '' }).valid, false);
    assert.equal(comfyuiDriver.validate({}).valid, false);
    assert.throws(() => comfyuiDriver.normalizeEndpoint({ baseUrl: '   ' }), /Base URL/);

    let called = false;
    const fetchImpl = async () => { called = true; return jsonResponse({ prompt_id: 'x' }); };
    await assert.rejects(() => comfyuiDriver.submit(
        { baseUrl: '', workflow: sampleWorkflow(), mapping: baseMapping, prompt: 'cat' },
        { baseUrl: '', workflow: sampleWorkflow(), fetchImpl }
    ), /Base URL/);
    await assert.rejects(() => comfyuiDriver.poll('abc', { baseUrl: '', fetchImpl }), /Base URL/);
    assert.equal(called, false);
});

test('跨源 endpointOverride 被拒绝且不会发送凭据', async () => {
    let called = false;
    const fetchImpl = async () => { called = true; return jsonResponse({ prompt_id: 'x' }); };
    const config = {
        baseUrl: 'http://127.0.0.1:8188',
        authType: 'bearer',
        key: 'secret-bearer-token',
        params: { endpointOverride: 'https://evil.example.com/prompt' }
    };
    assert.equal(comfyuiDriver.validate(config).valid, false);
    await assert.rejects(() => comfyuiDriver.submit({ workflow: sampleWorkflow() }, { ...config, fetchImpl }), /不同源/);

    const sameOrigin = comfyuiDriver.normalizeEndpoint({
        baseUrl: 'http://127.0.0.1:8188/',
        params: { endpointOverride: '/api/prompt?token=leaked' }
    });
    assert.equal(sameOrigin.promptUrl, 'http://127.0.0.1:8188/api/prompt');
    assert.equal(called, false);
});

test('probe 使用 GET /system_stats，listModels 提取 ckpt_name 并在失败时降级为空列表', async () => {
    const calls = [];
    const fetchImpl = async (url, opts) => {
        calls.push({ url, opts });
        if (url.endsWith('/system_stats')) return jsonResponse({ system: { comfyui_version: '0.3.0', ram_total: 1 } });
        if (url.endsWith('/object_info/CheckpointLoaderSimple')) {
            return jsonResponse({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [['a.safetensors', 'b.safetensors'], {}] } } } });
        }
        return jsonResponse({}, { status: 500 });
    };
    const ctx = { baseUrl: 'http://localhost:8188/', authType: 'api-key', key: 'comfy-api-key-12345', fetchImpl };
    const p = await comfyuiDriver.probe(ctx);
    assert.equal(p.ok, true);
    assert.equal(p.message, '连接成功（ComfyUI 0.3.0）');
    assert.equal(calls[0].url, 'http://localhost:8188/system_stats');
    assert.equal(calls[0].opts.method, 'GET');
    assert.equal(calls[0].opts.headers['X-API-Key'], 'comfy-api-key-12345');

    const models = await comfyuiDriver.listModels(ctx);
    assert.deepEqual(models, ['a.safetensors', 'b.safetensors']);

    const failModels = await comfyuiDriver.listModels({ ...ctx, fetchImpl: async () => jsonResponse({}, { status: 500 }) });
    assert.deepEqual(failModels, []);
    const networkFail = await comfyuiDriver.listModels({ ...ctx, fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
    assert.deepEqual(networkFail, []);
});

test('submit (/prompt) + 单次 poll (/history/{id} 四态) + resolveImage (/view 转 Blob) 与鉴权规则', async () => {
    const requests = [];
    const promptId = 'p-123';
    let pollStage = 0;
    const fetchImpl = async (url, opts = {}) => {
        requests.push({ url, opts });
        if (url.endsWith('/prompt')) {
            return jsonResponse({ prompt_id: promptId, number: 1, node_errors: {} });
        }
        if (url.endsWith(`/history/${promptId}`)) {
            pollStage += 1;
            if (pollStage === 1) return jsonResponse({}); // 排队中（history 尚未写入）
            if (pollStage === 2) return jsonResponse({ [promptId]: { status: { status_str: 'queued', completed: false } } });
            if (pollStage === 3) return jsonResponse({ [promptId]: { status: { status_str: 'running', completed: false, messages: [['execution_start', {}]] } } });
            if (pollStage === 4) {
                return jsonResponse({
                    [promptId]: {
                        status: { status_str: 'success', completed: true },
                        outputs: { '6': { images: [{ filename: 'RP_0001_.png', subfolder: 'sub dir', type: 'output' }] } }
                    }
                });
            }
            return jsonResponse({
                [promptId]: {
                    status: { status_str: 'error', completed: false, messages: [['execution_error', { exception_message: 'CUDA out of memory Bearer topsecret123' }]] }
                }
            });
        }
        if (url.includes('/view?')) {
            return {
                ok: true,
                status: 200,
                headers: { get: () => 'image/png' },
                blob: async () => new Blob(['png-bytes-comfy'], { type: 'image/png' })
            };
        }
        throw new Error(`unexpected URL: ${url}`);
    };
    const ctx = {
        baseUrl: 'http://localhost:8188',
        authType: 'bearer',
        key: 'topsecret123',
        fetchImpl,
        workflow: sampleWorkflow(),
        mapping: baseMapping,
        seed: 777
    };
    const submitted = await comfyuiDriver.submit({ prompt: 'space cat', negativePrompt: 'bad', size: '832x1216', model: 'v1.safetensors' }, ctx);
    assert.equal(submitted.status, 'queued');
    assert.equal(submitted.id, promptId);
    assert.equal(submitted.promptId, promptId);

    const promptReq = requests[0];
    assert.equal(promptReq.url, 'http://localhost:8188/prompt');
    assert.equal(promptReq.opts.method, 'POST');
    assert.equal(promptReq.opts.headers.Authorization, 'Bearer topsecret123');
    const body = JSON.parse(promptReq.opts.body);
    assert.ok(body.client_id);
    assert.equal(body.prompt['2'].inputs.text, 'space cat');
    assert.equal(body.prompt['3'].inputs.text, 'bad');
    assert.equal(body.prompt['4'].inputs.width, 832);
    assert.equal(body.prompt['4'].inputs.height, 1216);
    assert.equal(body.prompt['5'].inputs.seed, 777);
    assert.equal(body.prompt['1'].inputs.ckpt_name, 'v1.safetensors');

    const p1 = await comfyuiDriver.poll(submitted, ctx);
    const p2 = await comfyuiDriver.poll(submitted, ctx);
    const p3 = await comfyuiDriver.poll(submitted, ctx);
    const p4 = await comfyuiDriver.poll(submitted, ctx);
    assert.equal(p1.status, 'queued');
    assert.equal(p2.status, 'queued');
    assert.equal(p3.status, 'running');
    assert.equal(p4.status, 'done');
    assert.ok(requests.slice(1, 5).every(r => r.url === `http://localhost:8188/history/${promptId}` && r.opts.method === 'GET'));

    const p5 = await comfyuiDriver.poll(submitted, ctx);
    assert.equal(p5.status, 'failed');
    assert.match(p5.error, /CUDA out of memory/);
    assert.ok(!p5.error.includes('topsecret123'), '错误消息不能泄露 Bearer token');

    const imageUrl = comfyuiDriver.normalizeEndpoint(ctx).viewUrl(p4.images[0]);
    assert.equal(imageUrl, 'http://localhost:8188/view?filename=RP_0001_.png&subfolder=sub%20dir&type=output');
    const resolved = await comfyuiDriver.resolveImage({ images: p4.images }, ctx);
    assert.ok(resolved.blob instanceof Blob);
    assert.equal(resolved.mimeType, 'image/png');
    assert.equal(Buffer.from(await resolved.blob.arrayBuffer()).toString(), 'png-bytes-comfy');
    const viewReq = requests[requests.length - 1];
    assert.equal(viewReq.url, imageUrl);
    assert.equal(viewReq.opts.headers.Authorization, 'Bearer topsecret123');

    // 跨源下载图片绝不转发鉴权头
    const crossCtx = { ...ctx, fetchImpl: async (url, opts) => { requests.push({ url, opts }); return { ok: true, status: 200, headers: { get: () => 'image/webp' }, blob: async () => new Blob(['webp'], { type: 'image/webp' }) }; } };
    const crossResolved = await comfyuiDriver.resolveImage({ imageUrl: 'https://cdn.other.example.com/view?filename=x.png' }, crossCtx);
    assert.ok(crossResolved.blob instanceof Blob);
    const crossViewReq = requests[requests.length - 1];
    assert.equal(crossViewReq.opts.headers.Authorization, undefined);
    assert.equal(crossViewReq.opts.credentials, 'omit');

    // authType none 不附带鉴权头
    await comfyuiDriver.submit({ prompt: 'none-auth' }, { baseUrl: 'http://localhost:8188', authType: 'none', key: 'should-not-send', workflow: sampleWorkflow(), fetchImpl });
    assert.equal(requests[requests.length - 1].opts.headers.Authorization, undefined);
});

test('配合真实 image-generation.js 跑通完整异步流程与结果持久化', async () => {
    const seen = [];
    const fetchImpl = async (url, opts = {}) => {
        seen.push({ url, opts });
        if (url.endsWith('/prompt')) return jsonResponse({ prompt_id: 'job-abc' });
        if (url.endsWith('/history/job-abc')) {
            const historyCalls = seen.filter(s => s.url.endsWith('/history/job-abc')).length;
            if (historyCalls < 3) return jsonResponse({ 'job-abc': { status: { status_str: 'running', completed: false } } });
            return jsonResponse({
                'job-abc': {
                    status: { status_str: 'success', completed: true },
                    outputs: { '6': { images: [{ filename: 'done.png', subfolder: '', type: 'output' }] } }
                }
            });
        }
        if (url.includes('/view?')) {
            return { ok: true, status: 200, headers: { get: () => 'image/png' }, blob: async () => new Blob(['final-image'], { type: 'image/png' }) };
        }
        throw new Error(`unexpected ${url}`);
    };

    const drivers = { comfyui: comfyuiDriver };
    const providers = {
        comfy: {
            id: 'comfy',
            driver: 'comfyui',
            baseUrl: 'http://127.0.0.1:8188',
            authType: 'none',
            params: { workflow: sampleWorkflow(), mapping: baseMapping }
        }
    };
    const service = createImageGenerationService({ providers, drivers, assets: null, fetchImpl, pollIntervalMs: 10 });
    const progressStatuses = [];
    const record = await service.generate({
        providerId: 'comfy',
        prompt: 'a mountain',
        negativePrompt: 'fog',
        size: '1024x1024',
        params: { seed: 99 },
        pollIntervalMs: 10,
        onProgress: job => progressStatuses.push(job.status)
    });
    assert.equal(record.status, 'done');
    assert.equal(record.providerId, 'comfy');
    assert.equal(record.driver, 'comfyui');
    assert.ok(record.blob instanceof Blob);
    assert.equal(Buffer.from(await record.blob.arrayBuffer()).toString(), 'final-image');
    assert.ok(progressStatuses.includes('queued') || progressStatuses.includes('running'));
    assert.equal(record.id, 'job-abc');
    const submittedBody = JSON.parse(seen.find(s => s.url.endsWith('/prompt')).opts.body);
    assert.equal(submittedBody.prompt['2'].inputs.text, 'a mountain');
    assert.equal(submittedBody.prompt['3'].inputs.text, 'fog');
    assert.equal(submittedBody.prompt['5'].inputs.seed, 99);
});

test('配合真实 image-generation.js 时支持外部 AbortSignal 取消', async () => {
    let promptSubmitted = false;
    const fetchImpl = async (url, opts = {}) => {
        if (url.endsWith('/prompt')) {
            promptSubmitted = true;
            return jsonResponse({ prompt_id: 'never-done' });
        }
        if (url.endsWith('/history/never-done')) {
            return new Promise((resolve, reject) => {
                const onAbort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
                if (opts.signal?.aborted) return onAbort();
                opts.signal?.addEventListener('abort', onAbort, { once: true });
                setTimeout(() => {
                    opts.signal?.removeEventListener('abort', onAbort);
                    resolve(jsonResponse({ 'never-done': { status: { status_str: 'running', completed: false } } }));
                }, 50);
            });
        }
        throw new Error(`unexpected ${url}`);
    };
    const service = createImageGenerationService({
        providers: { comfy: { id: 'comfy', driver: 'comfyui', baseUrl: 'http://127.0.0.1:8188', params: { workflow: sampleWorkflow(), mapping: baseMapping } } },
        drivers: { comfyui: comfyuiDriver },
        assets: null,
        fetchImpl,
        pollIntervalMs: 20
    });
    const controller = new AbortController();
    const pending = service.generate({ providerId: 'comfy', prompt: 'cancel me', pollIntervalMs: 20, signal: controller.signal });
    await delay(40);
    controller.abort();
    const result = await pending;
    assert.equal(promptSubmitted, true);
    assert.equal(result.status, 'failed');
    assert.equal(result.code, 'ABORTED');
});

test('错误消息脱敏覆盖 token、API key 与查询参数凭据', async () => {
    const secret = 'super-secret-comfy-key-987654';
    const leakyFetch = async () => {
        throw new Error(`connect failed Authorization: Bearer ${secret} url=http://127.0.0.1:8188/prompt?api_key=${secret}&token=${secret}`);
    };
    await assert.rejects(
        () => comfyuiDriver.submit({ workflow: sampleWorkflow(), prompt: 'x' }, { baseUrl: 'http://127.0.0.1:8188', authType: 'bearer', key: secret, fetchImpl: leakyFetch }),
        err => {
            assert.ok(!err.message.includes(secret), `泄露了密钥: ${err.message}`);
            assert.match(err.message, /\[REDACTED\]/);
            return true;
        }
    );

    const httpErrorFetch = async () => jsonResponse({ error: `bad request token=${secret} Authorization: Bearer ${secret}` }, { status: 400 });
    await assert.rejects(
        () => comfyuiDriver.submit({ workflow: sampleWorkflow(), prompt: 'x' }, { baseUrl: 'http://127.0.0.1:8188', authType: 'api-key', key: secret, fetchImpl: httpErrorFetch }),
        err => {
            assert.ok(!err.message.includes(secret));
            return true;
        }
    );
});

test('parseWorkflowJson 拒绝数组上的非索引自有属性与访问器且不执行 getter', () => {
    const wf = sampleWorkflow();
    let getterCalled = false;
    const arr = ['node', 0];
    Object.defineProperty(arr, 'evil', {
        enumerable: true,
        get() {
            getterCalled = true;
            return () => 'boom';
        }
    });
    wf['3'].inputs.model = arr;
    assert.throws(() => comfyuiDriver.parseWorkflowJson(wf), /非索引自有属性/);
    assert.equal(getterCalled, false);

    const wf2 = sampleWorkflow();
    const arr2 = ['node', 0];
    arr2.extra = 'not-json-array-item';
    wf2['3'].inputs.model = arr2;
    assert.throws(() => comfyuiDriver.parseWorkflowJson(wf2), /非索引自有属性/);
});

test('submit 未传显式 mapping 时自动使用 inspectWorkflowNodes 建议映射写入提示词与尺寸', async () => {
    let sentBody = null;
    const fetchImpl = async (_url, init) => {
        sentBody = JSON.parse(init.body);
        return jsonResponse({ prompt_id: 'auto-map-1' });
    };
    const res = await comfyuiDriver.submit(
        { workflow: JSON.stringify(sampleWorkflow()), prompt: 'sunset ocean', negativePrompt: 'blurry', size: '横图', model: 'auto.safetensors' },
        { baseUrl: 'http://127.0.0.1:8188', fetchImpl }
    );
    assert.equal(res.promptId, 'auto-map-1');
    assert.equal(sentBody.prompt['2'].inputs.text, 'sunset ocean');
    assert.equal(sentBody.prompt['3'].inputs.text, 'blurry');
    assert.equal(sentBody.prompt['4'].inputs.width, 1216);
    assert.equal(sentBody.prompt['4'].inputs.height, 832);
    assert.equal(sentBody.prompt['1'].inputs.ckpt_name, 'auto.safetensors');

    // Empty optional model / negative keep workflow defaults during auto-mapping
    await comfyuiDriver.submit(
        { workflow: JSON.stringify(sampleWorkflow()), prompt: 'keep defaults', size: '竖图' },
        { baseUrl: 'http://127.0.0.1:8188', fetchImpl }
    );
    assert.equal(sentBody.prompt['2'].inputs.text, 'keep defaults');
    assert.equal(sentBody.prompt['3'].inputs.text, 'lowres');
    assert.equal(sentBody.prompt['1'].inputs.ckpt_name, 'default.safetensors');
});

test('内置 Seedream 图生图：上传参考图、组装 ByteDanceSeedreamNodeV3 工作流并透传 comfyOrgApiKey 与 Basic 鉴权', async () => {
    const calls = [];
    const fetchImpl = async (url, opts = {}) => {
        calls.push({ url, opts });
        if (url.endsWith('/upload/image')) return jsonResponse({ name: 'uploaded_ref.png', type: 'input' });
        if (url.endsWith('/prompt')) return jsonResponse({ prompt_id: 'p-sd', number: 1, node_errors: {} });
        return jsonResponse({}, { status: 404 });
    };
    const ctx = {
        baseUrl: 'https://comfy.example',
        authType: 'basic',
        key: 'user:pass123',
        params: {
            workflowMode: 'seedream-edit',
            seedreamModel: 'seedream 5.0 pro',
            comfyOrgApiKey: 'comfyui-org-key'
        },
        fetchImpl
    };
    const b64 = Buffer.from('fake-image').toString('base64');
    const submitted = await comfyuiDriver.submit({ prompt: '改图指令', inputImage: `data:image/png;base64,${b64}`, seed: 7 }, ctx);
    assert.equal(submitted.promptId, 'p-sd');
    assert.equal(calls.length, 2);
    assert.ok(calls[0].url.endsWith('/upload/image'));
    assert.equal(calls[0].opts.method, 'POST');
    assert.equal(calls[0].opts.headers.Authorization, 'Basic ' + Buffer.from('user:pass123').toString('base64'));
    assert.ok(calls[0].opts.body instanceof FormData);
    const promptBody = JSON.parse(calls[1].opts.body);
    assert.deepEqual(promptBody.extra_data, { api_key_comfy_org: 'comfyui-org-key' });
    assert.equal(promptBody.prompt['1'].class_type, 'LoadImage');
    assert.equal(promptBody.prompt['1'].inputs.image, 'uploaded_ref.png');
    assert.equal(promptBody.prompt['2'].class_type, 'ByteDanceSeedreamNodeV3');
    assert.equal(promptBody.prompt['2'].inputs.prompt, '改图指令');
    assert.equal(promptBody.prompt['2'].inputs.model, 'seedream 5.0 pro');
    assert.equal(promptBody.prompt['2'].inputs['model.size_preset'], '(1K) 832x1248 (2:3)');
    assert.equal(promptBody.prompt['2'].inputs['model.prompt_optimization'], 'standard');
    assert.equal(promptBody.prompt['2'].inputs['model.thinking'], true);
    assert.deepEqual(promptBody.prompt['2'].inputs['model.images.image_1'], ['1', 0]);
    // lite 模式应带 max_images / fail_on_partial 且不需要 prompt_optimization
    calls.length = 0;
    await comfyuiDriver.submit({ prompt: 'lite 改图', inputImage: `data:image/png;base64,${b64}` }, { ...ctx, params: { workflowMode: 'seedream-edit' } });
    const liteBody = JSON.parse(calls[1].opts.body);
    assert.equal(liteBody.prompt['2'].inputs.model, 'seedream 5.0 lite');
    assert.equal(liteBody.prompt['2'].inputs['model.max_images'], 1);
    assert.equal(liteBody.prompt['2'].inputs['model.fail_on_partial'], false);
    assert.equal(liteBody.prompt['2'].inputs['model.prompt_optimization'], undefined);
    assert.equal(liteBody.extra_data, undefined);
    // seed 合法上界 2147483647 应原样保留；2147483648 与超过上限的值才归一化
    calls.length = 0;
    await comfyuiDriver.submit({ prompt: 'seed max', inputImage: `data:image/png;base64,${b64}`, seed: 2147483647 }, { ...ctx, params: { workflowMode: 'seedream-edit' } });
    assert.equal(JSON.parse(calls[1].opts.body).prompt['2'].inputs['model.seed'], 2147483647);
    calls.length = 0;
    await comfyuiDriver.submit({ prompt: 'seed overflow', inputImage: `data:image/png;base64,${b64}`, seed: 2147483648 }, { ...ctx, params: { workflowMode: 'seedream-edit' } });
    assert.equal(JSON.parse(calls[1].opts.body).prompt['2'].inputs['model.seed'], 0);
    calls.length = 0;
    await comfyuiDriver.submit({ prompt: 'seed 测试', inputImage: `data:image/png;base64,${b64}`, seed: 3000000000 }, { ...ctx, params: { workflowMode: 'seedream-edit' } });
    const seedBody = JSON.parse(calls[1].opts.body);
    assert.equal(seedBody.prompt['2'].inputs['model.seed'], 3000000000 % 2147483648);
});

test('内置 Seedream 图生图：并发上传使用唯一文件名且禁用覆盖、保留 subfolder、request.model 优先、统一脱敏 Org Key 与 Basic 凭据', async () => {
    const uploadedFiles = [];
    const fetchImpl = async (url, opts = {}) => {
        if (url.endsWith('/upload/image')) {
            const file = opts.body.get('image');
            uploadedFiles.push({ name: file.name, overwrite: opts.body.get('overwrite') });
            return jsonResponse({ name: `srv_${uploadedFiles.length}.png`, subfolder: 'refs/2027', type: 'input' });
        }
        if (url.endsWith('/prompt')) return jsonResponse({ prompt_id: 'p-override', number: 1, node_errors: {} });
        return jsonResponse({}, { status: 404 });
    };
    const b64 = Buffer.from('fake-image').toString('base64');
    const ctx = {
        baseUrl: 'https://comfy.example',
        authType: 'basic',
        key: 'alice:supersecretpass',
        params: {
            workflowMode: 'seedream-edit',
            seedreamModel: 'seedream 5.0 lite',
            comfyOrgApiKey: 'comfyui-secret-org-key-999'
        },
        fetchImpl
    };
    const [r1, r2] = await Promise.all([
        comfyuiDriver.submit({ prompt: 'edit 1', model: 'seedream 5.0 pro', inputImage: `data:image/png;base64,${b64}` }, ctx),
        comfyuiDriver.submit({ prompt: 'edit 2', model: 'seedream 5.0 pro', inputImage: `data:image/png;base64,${b64}` }, ctx)
    ]);
    assert.equal(r1.promptId, 'p-override');
    assert.equal(r2.promptId, 'p-override');
    assert.equal(uploadedFiles.length, 2);
    assert.notEqual(uploadedFiles[0].name, uploadedFiles[1].name);
    assert.equal(uploadedFiles[0].overwrite, 'false');
    assert.equal(uploadedFiles[1].overwrite, 'false');

    // 验证 subfolder 拼接与 request.model 覆盖
    let submittedPrompt = null;
    await comfyuiDriver.submit(
        { prompt: 'override model', model: 'seedream 5.0 pro', inputImage: `data:image/png;base64,${b64}` },
        {
            ...ctx,
            fetchImpl: async (url, opts = {}) => {
                if (url.endsWith('/upload/image')) return jsonResponse({ name: 'img.png', subfolder: 'sub/dir', type: 'input' });
                submittedPrompt = JSON.parse(opts.body);
                return jsonResponse({ prompt_id: 'p-model' });
            }
        }
    );
    assert.equal(submittedPrompt.prompt['1'].inputs.image, 'sub/dir/img.png');
    assert.equal(submittedPrompt.prompt['2'].inputs.model, 'seedream 5.0 pro');
    assert.equal(submittedPrompt.prompt['2'].inputs['model.prompt_optimization'], 'standard');

    // 验证 submit 和 poll 错误响应中的 Org Key 与 Basic 凭据全部脱敏
    const basicToken = Buffer.from('alice:supersecretpass').toString('base64');
    await assert.rejects(
        () => comfyuiDriver.submit(
            { prompt: 'fail submit', inputImage: `data:image/png;base64,${b64}` },
            {
                ...ctx,
                fetchImpl: async (url) => {
                    if (url.endsWith('/upload/image')) return jsonResponse({ name: 'ok.png', type: 'input' });
                    return jsonResponse({ error: `bad key comfyui-secret-org-key-999 and ${basicToken} and supersecretpass` }, { status: 400 });
                }
            }
        ),
        err => {
            assert.doesNotMatch(err.message, /comfyui-secret-org-key-999/);
            assert.doesNotMatch(err.message, new RegExp(basicToken));
            assert.doesNotMatch(err.message, /supersecretpass/);
            return true;
        }
    );
    const pollRes = await comfyuiDriver.poll('p-err', {
        ...ctx,
        fetchImpl: async () => jsonResponse({
            'p-err': {
                status: {
                    status_str: 'error',
                    messages: [['execution_error', { exception_message: `echo comfyui-secret-org-key-999 ${basicToken} supersecretpass` }]]
                }
            }
        })
    });
    assert.equal(pollRes.status, 'failed');
    assert.doesNotMatch(pollRes.error, /comfyui-secret-org-key-999/);
    assert.doesNotMatch(pollRes.error, new RegExp(basicToken));
    assert.doesNotMatch(pollRes.error, /supersecretpass/);

    // 验证 Basic <base64> 格式下 poll/resolveImage fetch 拒绝与 blob() 失败均脱敏明文密码和 token
    const basicPrefixedCtx = {
        ...ctx,
        key: `Basic ${basicToken}`
    };
    await assert.rejects(
        () => comfyuiDriver.poll('p-net', {
            ...basicPrefixedCtx,
            fetchImpl: async () => { throw new Error(`net fail ${basicToken} supersecretpass comfyui-secret-org-key-999`); }
        }),
        err => {
            assert.doesNotMatch(err.message, /comfyui-secret-org-key-999/);
            assert.doesNotMatch(err.message, new RegExp(basicToken));
            assert.doesNotMatch(err.message, /supersecretpass/);
            return true;
        }
    );
    await assert.rejects(
        () => comfyuiDriver.resolveImage('https://comfy.example/view?filename=a.png', {
            ...basicPrefixedCtx,
            fetchImpl: async () => ({
                ok: true,
                status: 200,
                headers: { get: () => 'image/png' },
                blob: async () => { throw new Error(`blob fail ${basicToken} supersecretpass comfyui-secret-org-key-999`); }
            })
        }),
        err => {
            assert.doesNotMatch(err.message, /comfyui-secret-org-key-999/);
            assert.doesNotMatch(err.message, new RegExp(basicToken));
            assert.doesNotMatch(err.message, /supersecretpass/);
            return true;
        }
    );
});
