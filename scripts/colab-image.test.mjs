import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const generation = require('../assets/js/image-generation.js');
const source = readFileSync(new URL('../assets/js/colab-image.js', import.meta.url), 'utf8');
const app = readFileSync(new URL('../assets/js/app.js', import.meta.url), 'utf8');
const active = { stage: 'ready', session: 'local-session', gpu: 'A100', active: true, canRelease: true };
const result = { png: 'iVBORw0KGgo=', width: 768, height: 768 };

function harness({ platform = 'android', installed = true, frame = false, stored, status = { stage: 'idle' }, draw } = {}) {
    const calls = [];
    const saved = [];
    const assets = [];
    let listener;
    let persist;
    const plugin = {
        addListener(event, callback) {
            assert.equal(event, 'status');
            listener = callback;
            return { remove() { listener = null; } };
        },
        async getStatus() { calls.push('status'); return status; },
        async connect(options) { calls.push(options?.switchAccount ? 'switch' : 'connect'); return { stage: 'auth', active: true }; },
        async recover(options) { calls.push(options?.switchAccount ? 'switch-recover' : 'recover'); return { stage: 'auth', active: true }; },
        async forgetAccount() { calls.push('forget'); return { stage: 'idle', account: 'none' }; },
        async release() { calls.push('release'); return { stage: 'released' }; },
        async generate(payload) { calls.push(payload); return draw ? draw(payload) : result; },
        async cancel(payload) { calls.push({ cancel: payload }); }
    };
    const win = {
        top: null, self: frame ? {} : null, crypto, RPHubImageGeneration: generation,
        Vue: { reactive: o => o, watch: (_, fn) => { persist = fn; } },
        document: { addEventListener() {}, removeEventListener() {} },
        localStorage: {
            getItem: () => JSON.stringify(stored),
            setItem: (_, prefs) => saved.push(JSON.parse(prefs))
        },
        Capacitor: {
            isNativePlatform: () => platform !== 'web', getPlatform: () => platform,
            Plugins: installed ? { RPHubColab: plugin } : {}
        }
    };
    vm.runInNewContext(source, { window: win, atob, Blob, Uint8Array, Uint32Array });
    const client = win.RPHubColabImage.create({
        notify() {},
        assets: { async saveBlob(blob) { assets.push(blob); return { assetId: 'local-png' }; } }
    });
    return { client, calls, assets, saved, persist, change: state => listener(state) };
}

test('web, iOS, child frames and old APKs do not touch Colab or inherit its preference', async () => {
    for (const options of [{ platform: 'web' }, { platform: 'ios' }, { frame: true }, { installed: false }]) {
        const { client, calls } = harness({ ...options, stored: { mode: 'colab' } });
        assert.equal(client.ui.available, false);
        assert.equal(client.ui.prefs.mode, 'online');
        assert.equal(await client.choose(), 'online');
        await client.connect();
        assert.deepEqual(calls, []);
    }
});

test('opening settings and switching mode never authorize or start a GPU, and prefs exclude runtime data', async () => {
    const h = harness({ stored: { account: 'example', key: 'never-copy', size: 'huge' } });
    assert.equal(h.client.ui.prefs.mode, 'online');
    h.client.ui.prefs.mode = 'colab';
    h.change(active);
    h.persist();
    assert.deepEqual(h.calls, ['status']);
    assert.deepEqual(Object.keys(h.saved[0]).sort(), ['mode', 'negative', 'seed', 'size']);
    assert.equal(h.saved[0].size, '768x768');
    assert.ok(!JSON.stringify(h.saved).includes(active.session));
    const oneOff = h.client.choose();
    h.client.decide('online');
    assert.equal(await oneOff, 'online');
    assert.equal(h.client.ui.prefs.mode, 'colab');
    h.client.ui.prefs.mode = 'online';
    const second = h.client.choose();
    h.client.decide('colab');
    assert.equal(await second, 'colab');
    assert.equal(h.client.ui.prefs.mode, 'online');
    assert.equal(h.client.ui.canRelease, true);
    await h.client.release();
    assert.equal(h.client.ui.ready, false);
    assert.deepEqual(h.calls, ['status', 'release']);
});

test('pending release goes only to account-matched cleanup, never allocation', async () => {
    const h = harness();
    h.change({ stage: 'pending', error: 'WRONG_ACCOUNT' });
    assert.match(h.client.ui.error, /上次启动/);
    assert.equal(h.client.ui.expanded, true);
    await h.client.connect();
    assert.deepEqual(h.calls, ['status', 'recover']);
});

test('snapshotted prompt and generation settings produce a local asset, without online config or session in history', async () => {
    const h = harness();
    h.change(active);
    Object.assign(h.client.ui.prefs, { seed: '318', negative: 'low quality' });
    const snap = h.client.snapshot();
    Object.assign(h.client.ui.prefs, { seed: '777', negative: 'changed', size: '960x640' });
    const record = await h.client.generate(snap, { prompt: 'coast', key: 'never-copy', baseUrl: 'https://example.invalid' });
    assert.equal(record.status, 'done');
    assert.equal(record.providerId, 'colab');
    assert.equal(record.model, 'Animagine XL 4.0');
    assert.equal(record.assetId, 'local-png');
    assert.equal(record.imageUrl, '');
    assert.equal(record.blob.type, 'image/png');
    assert.equal(h.assets.length, 1);
    assert.equal(h.calls[1].seed, 318);
    assert.equal(h.calls[1].negative, 'low quality');
    assert.equal(h.calls[1].size, '768x768');
    assert.deepEqual(Object.keys(h.calls[1]).sort(), ['negative', 'prompt', 'requestId', 'seed', 'session', 'size']);
    assert.doesNotMatch(JSON.stringify(record), /never-copy|local-session|coast|base64/);
});

test('offline and stale sessions, invalid input and rejected calls never retry, leak native errors or store an image', async () => {
    const h = harness({ draw: () => { throw Object.assign(new Error('hidden'), { code: 'HTTP_401' }); } });
    const submit = config => h.client.generate(config, { prompt: 'test' });
    assert.equal((await submit(h.client.snapshot())).status, 'failed');
    h.change(active);
    const original = h.client.snapshot();
    h.change({ ...active, session: 'other' });
    assert.equal((await submit(original)).status, 'failed');
    for (const seed of ['-1', '4294967296', '0x10', '1e3', '1.5']) {
        h.client.ui.prefs.seed = seed;
        assert.equal((await submit(h.client.snapshot())).status, 'failed');
    }
    assert.equal(h.calls.length, 1);
    h.client.ui.prefs.seed = '4294967295';
    const failed = await submit(h.client.snapshot());
    assert.match(failed.error, /授权/);
    assert.doesNotMatch(failed.error, /hidden/);
    assert.equal(h.calls.length, 2);
    assert.equal(h.assets.length, 0);
});

test('aborting a queued generation addresses only that request in its original session', async () => {
    let complete;
    const h = harness({ draw: () => new Promise(resolve => { complete = resolve; }) });
    h.change(active);
    const controller = new AbortController();
    const pending = h.client.generate(h.client.snapshot(), { prompt: 'mountains', signal: controller.signal });
    controller.abort();
    assert.equal((await pending).code, 'ABORTED');
    assert.equal(h.calls[2].cancel.requestId, h.calls[1].requestId);
    assert.equal(h.calls[2].cancel.session, active.session);
    complete(result);
    assert.equal(h.assets.length, 0);
});

test('application chat routing snapshots the chosen path before any online processing, also on streaming rerenders', async () => {
    let complete;
    const h = harness({ draw: () => new Promise(resolve => { complete = resolve; }) });
    h.change(active);
    const calls = [];
    const context = {
        colab: h.client, settings: { imageProviderId: 'online', imageProviders: { online: { model: 'online' } } },
        RPHubImagePromptOptimizer: null, imageProviderKeys: { online: 'online-only' }, generatedImageTasks: new Map(), AbortController,
        getCurrentStoryBranchScopeId: () => 'branch', RPHubImageGeneration: generation,
        RPHubImageProviders: { resolveImageSlotCustomArtists: () => '' },
        resolveGeneratedImageDriver: () => { calls.push('driver'); return {}; },
        imageGenerationService: { generate: async () => { calls.push('online'); return { status: 'done' }; } },
        shouldRefineGeneratedImage: () => { calls.push('refine'); return false; }
    };
    const extract = (a, b) => app.slice(app.indexOf('const ' + a), app.indexOf('const ' + b, app.indexOf('const ' + a)));
    vm.runInNewContext(extract('snapshotActiveImageForTask', 'manualImage') +
        extract('startGeneratedImageTask', 'loadGeneratedImageCard') + 'this.start = startGeneratedImageTask;', context);
    const task = context.start('scene', 'm1', false, 'colab');
    assert.equal(context.start('scene', 'm1', false, 'online'), task);
    complete(result);
    assert.equal((await task.promise).status, 'done');
    assert.deepEqual(calls, []);
    h.client.ui.prefs.mode = 'colab';
    h.change({ stage: 'released' });
    const failed = await context.start('scene', 'm2', false).promise;
    assert.equal(failed.status, 'failed');
    assert.deepEqual(calls, []);
    assert.equal((await context.start('scene', 'm2', true, 'online').promise).status, 'done');
    assert.deepEqual(calls, ['driver', 'online', 'refine']);
    assert.equal(h.client.ui.prefs.mode, 'colab');
});

test('workshop avatar is a one-off Blob, and a stale provider selection cannot send it elsewhere', async () => {
    const h = harness();
    h.change(active);
    const replies = [];
    const origin = 'https://localhost';
    const context = {
        AbortController, URL, console, colab: h.client, colabDefault: { value: true },
        imageProviderKeys: { 'sta1n-nai': 'never-send' },
        settings: { imageProviderId: 'sta1n-nai', imageProviders: {} },
        isTrustedGeneratorEvent: e => e.origin === origin,
        workshopImageControllers: new Map(), RPHubImageGeneration: generation,
        cardUtils: { blobToDataUrl: async () => 'data:image/png;base64,' + result.png }
    };
    vm.runInNewContext(app.slice(app.indexOf('const SIGNED_OR_QUERY_RE'), app.indexOf('let workshopImportPending = false;'))
        + 'this.request = handleWorkshopImageRequest;', context);
    const event = {
        origin, source: { postMessage: (data, to) => { assert.equal(to, origin); replies.push(data); } },
        data: { requestId: 'req-1', providerId: 'colab', tag: 'portrait' }
    };
    await context.request({ ...event, origin: 'https://invalid.example' });
    assert.equal(replies.length, 0);
    await context.request(event);
    assert.equal(replies[0].status, 'done');
    assert.equal(replies[0].blob.type, 'image/png');
    assert.equal(replies[0].providerId, 'colab');
    assert.equal(h.assets.length, 0);
    assert.doesNotMatch(JSON.stringify(replies[0]), /local-session|never-send|portrait/);
    context.colabDefault.value = false;
    await context.request(event);
    assert.match(replies[1].error, /已变更/);
    assert.equal(h.calls.length, 2);
});

test('a failed Colab card stays failed when reloaded with an online default', async () => {
    const message = { id: 'm', content: 'image###moon###' };
    let writes = 0;
    let requests = 0;
    const row = { dataset: { chatIndex: 0 }, querySelectorAll: () => [card] };
    const card = {
        isConnected: true, closest: () => row, dataset: { imageTag: 'moon' },
        style: {}, querySelector: () => null, classList: { add() {}, remove() {} }
    };
    const context = {
        colab: { ui: { prefs: { mode: 'colab', size: '768x768' } } },
        settings: { imageProviders: {} }, performance, chatHistory: { value: [message] },
        helperTextMode: { value: false }, normalizeImageDimensions: () => null,
        startGeneratedImageTask: () => {
            requests++;
            return {
                providerId: 'colab', size: '768x768', cards: new Set(),
                promise: Promise.resolve({ status: 'failed', error: '请重试' })
            };
        },
        renderGeneratedImageState: () => {}, scheduleChatHistorySave: () => { writes++; }
    };
    vm.runInNewContext(app.slice(app.indexOf('const loadGeneratedImageCard'), app.indexOf('const hydrateGeneratedImages'))
        + 'this.load = loadGeneratedImageCard;', context);
    assert.equal((await context.load(card)).status, 'failed');
    assert.equal(writes, 1);
    context.chatHistory.value[0] = JSON.parse(JSON.stringify(message));
    context.colab.ui.prefs.mode = 'online';
    assert.equal((await context.load(card)).status, 'failed');
    assert.equal(requests, 1);
});

test('restoring an account never starts a runtime, and switching stays local to the chosen action', async () => {
    const h = harness({ stored: { mode: 'colab' } });
    h.change({ stage: 'idle', account: 'restoring' });
    assert.equal(h.client.ui.accountBusy, true);
    h.change({ stage: 'idle', account: 'linked' });
    assert.equal(h.client.ui.accountBusy, false);
    assert.equal(h.client.ui.remembered, true);
    assert.equal(h.client.ui.ready, false);
    assert.match(h.client.ui.connectLabel, /上次/);
    assert.deepEqual(h.calls, ['status']);
    await h.client.switchAccount();
    h.change({ stage: 'pending', account: 'linked' });
    await h.client.switchAccount();
    h.change({ stage: 'released', account: 'reauthorize' });
    assert.match(h.client.ui.connectLabel, /重新授权/);
    await h.client.forgetAccount();
    assert.equal(h.client.ui.remembered, false);
    assert.equal(h.client.ui.prefs.mode, 'colab');
    assert.deepEqual(h.calls, ['status', 'switch', 'switch-recover', 'forget']);
});
