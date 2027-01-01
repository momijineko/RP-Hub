import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ImageAssets = require('../assets/js/image-assets.js');
const ImageGeneration = require('../assets/js/image-generation.js');
const {
    ASSET_KEY_PREFIX,
    base64ToBlob,
    createAssetStore,
    createObjectUrlRegistry
} = ImageAssets;
const { createImageGenerationService } = ImageGeneration;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const createMemoryAdapter = () => {
    const map = new Map();
    return {
        map,
        get: key => map.get(key),
        set: (key, value) => { map.set(key, value); },
        delete: key => { map.delete(key); },
        keys: () => [...map.keys()]
    };
};

test('base64ToBlob supports data URLs and raw base64', async () => {
    const raw = Buffer.from('hello image', 'utf8');
    const b64 = raw.toString('base64');
    const fromDataUrl = base64ToBlob(`data:image/webp;base64,${b64}`);
    assert.equal(fromDataUrl.type, 'image/webp');
    assert.equal(fromDataUrl.size, raw.length);
    assert.equal(Buffer.from(new Uint8Array(await fromDataUrl.arrayBuffer())).toString(), 'hello image');

    const fromRaw = base64ToBlob(b64, 'image/jpeg');
    assert.equal(fromRaw.type, 'image/jpeg');
    assert.equal(fromRaw.size, raw.length);
});

test('assetStore saves, lists, deletes and cleans orphan assets without touching others', async () => {
    const adapter = createMemoryAdapter();
    const store = createAssetStore({ storageAdapter: adapter });
    adapter.map.set('other_key', { keep: true });

    const blob = new Blob(['abc'], { type: 'image/png' });
    const savedA = await store.saveBlob(blob, { width: 100, height: 80 });
    assert.ok(savedA.assetId);
    assert.equal(savedA.byteLength, 3);
    assert.equal(savedA.width, 100);
    assert.ok(adapter.map.has(`${ASSET_KEY_PREFIX}${savedA.assetId}`));

    const savedB = await store.saveBase64(btoa('defg'), 'image/webp', { assetId: 'fixed_b' });
    assert.equal(savedB.mimeType, 'image/webp');

    const got = await store.getAsset(savedA.assetId);
    assert.equal(got.blob.size, 3);
    assert.equal(got.mimeType, 'image/png');
    assert.equal(await store.getAsset('missing'), null);

    const ids = await store.listAssetIds();
    assert.deepEqual(ids.sort(), [savedA.assetId, savedB.assetId].sort());

    const deletedCount = await store.cleanupOrphanAssets(new Set([savedB.assetId]));
    assert.equal(deletedCount, 1);
    assert.equal(await store.getAsset(savedA.assetId), null);
    assert.ok(await store.getAsset(savedB.assetId));

    assert.equal(await store.deleteAsset(savedB.assetId), true);
    assert.deepEqual(await store.listAssetIds(), []);
    assert.equal(adapter.map.get('other_key').keep, true);
});

test('assetStore returns readable QUOTA_EXCEEDED result without deleting existing assets', async () => {
    const adapter = createMemoryAdapter();
    let failWrites = false;
    const store = createAssetStore({
        storageAdapter: {
            ...adapter,
            set(key, value) {
                if (failWrites) {
                    throw Object.assign(new Error('QuotaExceededError: quota exceeded'), { name: 'QuotaExceededError' });
                }
                adapter.set(key, value);
            }
        }
    });
    const first = await store.saveBlob(new Blob(['keep']), { assetId: 'keep_me' });
    assert.equal(first.assetId, 'keep_me');
    failWrites = true;
    const failed = await store.saveBlob(new Blob(['too big']));
    assert.equal(failed.code, 'QUOTA_EXCEEDED');
    assert.match(failed.message, /空间不足/);
    assert.ok(await store.getAsset('keep_me'), 'existing asset must not be deleted on quota error');
});

test('objectUrlRegistry reuses URLs and releases them without leaks', () => {
    const created = [];
    const revoked = [];
    let seq = 0;
    const registry = createObjectUrlRegistry({
        createObjectURL: blob => {
            const url = `blob:mock-${++seq}`;
            created.push([url, blob]);
            return url;
        },
        revokeObjectURL: url => revoked.push(url)
    });
    const blobA = new Blob(['a']);
    const urlA1 = registry.acquire('a', blobA);
    const urlA2 = registry.acquire('a', blobA);
    assert.equal(urlA1, urlA2);
    assert.equal(created.length, 1);

    assert.equal(registry.release('a'), true);
    assert.deepEqual(revoked, [], 'shared URL must survive while references remain');
    assert.equal(registry.size, 1);
    assert.equal(registry.release('a'), true);
    assert.equal(registry.release('a'), false);
    assert.deepEqual(revoked, [urlA1]);

    registry.acquire('b', new Blob(['b']));
    registry.acquire('c', new Blob(['c']));
    registry.revokeAll();
    assert.equal(registry.size, 0);
    assert.equal(revoked.length, 3);
});

test('generate handles sync drivers returning blob, base64 or imageUrl and saves assets', async () => {
    const adapter = createMemoryAdapter();
    const assets = createAssetStore({ storageAdapter: adapter });
    const blobOut = new Blob(['png-bytes'], { type: 'image/png' });
    const drivers = {
        blob: { generate: async ({ prompt }) => ({ blob: blobOut, width: 64, height: 32, meta: prompt }) },
        b64: { generate: async () => ({ base64: btoa('b64-data') }) },
        url: { generate: async () => ({ imageUrl: 'https://cdn.example.com/img.png?token=secret-token' }) }
    };
    const providers = {
        p_blob: { id: 'p_blob', driver: 'blob', model: 'm1', key: 'secret-key-123' },
        p_b64: { id: 'p_b64', driver: 'b64', model: 'm2' },
        p_url: { id: 'p_url', driver: 'url', model: 'm3' }
    };
    const service = createImageGenerationService({ providers, drivers, assets });

    const r1 = await service.generate({ taskKey: 't1', providerId: 'p_blob', prompt: 'cat' });
    assert.equal(r1.status, 'done');
    assert.ok(r1.assetId);
    assert.equal(r1.width, 64);
    assert.equal(r1.blob, blobOut);

    const r2 = await service.generate({ taskKey: 't2', providerId: 'p_b64', prompt: 'dog' });
    assert.equal(r2.status, 'done');
    assert.ok(r2.assetId);

    const r3 = await service.generate({ taskKey: 't3', providerId: 'p_url', prompt: 'sky' });
    assert.equal(r3.status, 'done');
    assert.equal(r3.imageUrl, 'https://cdn.example.com/img.png');
    assert.equal(r3.assetId, '');
});

test('generate supports async submit+poll with progress callbacks and task deduplication', async () => {
    let submits = 0;
    const drivers = {
        asyncDrv: {
            submit: async () => {
                submits++;
                return { id: 'job-1', status: 'queued' };
            },
            poll: async (id) => {
                assert.equal(id, 'job-1');
                pollCount++;
                if (pollCount < 3) return { status: 'running', progress: pollCount * 30 };
                return { status: 'done', base64: btoa('async-result') };
            }
        }
    };
    let pollCount = 0;
    const providers = { asyncP: { id: 'asyncP', driver: 'asyncDrv', key: 'k' } };
    const service = createImageGenerationService({ providers, drivers, assets: null, pollIntervalMs: 5 });

    const progressA = [];
    const progressB = [];
    const p1 = service.generate({ taskKey: 'same', providerId: 'asyncP', prompt: 'a', onProgress: p => progressA.push(p) });
    await delay(2);
    const p2 = service.generate({ taskKey: 'same', providerId: 'asyncP', prompt: 'a', onProgress: p => progressB.push(p) });
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(submits, 1, 'deduplicated task submits only once');
    assert.equal(r1.status, 'done');
    assert.equal(r2.status, 'done');
    assert.ok(progressA.some(p => p.status === 'running'));
    assert.ok(progressB.length > 0, 'second listener receives progress / latest snapshot');

    // fresh: true must not reuse
    await service.generate({ taskKey: 'same', providerId: 'asyncP', prompt: 'a', fresh: true });
    assert.equal(submits, 2);
});

test('resolveProviderContext snapshot isolates running tasks from later setting mutations', async () => {
    let seenModel = null;
    let releaseGate;
    const gate = new Promise(resolve => { releaseGate = resolve; });
    const mutableSettings = { model: 'model-v1', key: 'key-v1', size: '方图' };
    const drivers = {
        snap: {
            generate: async (ctx) => {
                await gate;
                seenModel = ctx.model;
                return { imageUrl: 'https://cdn.example.com/a.png' };
            }
        }
    };
    const service = createImageGenerationService({ providers: { sp: { id: 'sp', driver: 'snap' } }, drivers, assets: null });
    const snapshot = service.resolveProviderContext('sp', mutableSettings);
    mutableSettings.model = 'model-v2';
    mutableSettings.key = 'key-v2';
    assert.equal(snapshot.model, 'model-v1');
    assert.equal(snapshot.key, 'key-v1');

    const running = service.generate({
        providerId: 'sp', prompt: 'snap-test', snapshot,
        params: { nested: { a: 1 } }
    });
    mutableSettings.model = 'model-v3';
    releaseGate();
    await running;
    assert.equal(seenModel, 'model-v1');
});

test('AbortSignal cancellation stops polling and returns cancelled status', async () => {
    let polls = 0;
    const drivers = {
        slow: {
            submit: async () => ({ id: 'slow-job' }),
            poll: async (_id, { signal }) => {
                assert.equal(signal.aborted, false);
                polls++;
                return { status: 'running' };
            }
        }
    };
    const service = createImageGenerationService({
        providers: { sp: { id: 'sp', driver: 'slow' } }, drivers, assets: null, pollIntervalMs: 30
    });
    const controller = new AbortController();
    const p = service.generate({ taskKey: 'abort-task', providerId: 'sp', prompt: 'x', signal: controller.signal });
    await delay(10);
    controller.abort();
    const result = await p;
    assert.equal(result.status, 'failed');
    assert.equal(result.code, 'ABORTED');
    const after = polls;
    await delay(60);
    assert.equal(polls, after, 'polling stops after abort');
});

test('error messages are sanitized of keys, tokens and query credentials', async () => {
    const secret = 'super-secret-key-999';
    const drivers = {
        bad: {
            generate: async () => {
                throw new Error(`Request failed with Bearer ${secret} at https://api.example.com/gen?token=${secret}&x=1 key=${secret}`);
            }
        }
    };
    const service = createImageGenerationService({
        providers: { bp: { id: 'bp', driver: 'bad', key: secret } }, drivers, assets: null
    });
    const result = await service.generate({ providerId: 'bp', prompt: 'x' });
    assert.equal(result.status, 'failed');
    assert.ok(!result.error.includes(secret), `must not leak secret: ${result.error}`);
    assert.ok(!result.error.includes('token=' + secret));
});

test('probe, listModels and fetchBalance dispatch to drivers and degrade when unsupported', async () => {
    const drivers = {
        full: {
            probe: async ({ baseUrl }) => ({ ok: true, baseUrl }),
            listModels: async () => ({ supported: true, models: ['m-a'] }),
            fetchBalance: async () => ({ balance: 42 })
        },
        bare: {}
    };
    const service = createImageGenerationService({
        providers: { fp: { id: 'fp', driver: 'full', baseUrl: 'https://example.com' }, bp: { id: 'bp', driver: 'bare' } },
        drivers
    });
    const probed = await service.probe('fp');
    assert.equal(probed.ok, true);
    assert.equal(probed.baseUrl, 'https://example.com');
    assert.deepEqual(await service.listModels('bp'), { supported: false, models: [] });
    assert.deepEqual(await service.fetchBalance('bp'), { supported: false, balance: null });
});

test('resolveHistoryImage honors priority, legacy sta1n-nai fallback and key isolation', async () => {
    const assetBlob = new Blob(['stored'], { type: 'image/png' });
    const assets = {
        getAsset: async id => (id === 'hit' ? { blob: assetBlob, mimeType: 'image/png' } : null)
    };
    const drivers = { legacy: {} };
    const providers = {
        'sta1n-nai': { id: 'sta1n-nai', key: 'sta1n-key' },
        other: { id: 'other', key: 'other-key' }
    };
    const service = createImageGenerationService({ providers, drivers, assets });

    // 1. assetId wins
    const byAsset = await service.resolveHistoryImage({ assetId: 'hit', imageUrl: 'https://cdn.example.com/x.png' });
    assert.equal(byAsset.source, 'asset');
    assert.equal(byAsset.blob, assetBlob);

    // 2. safe public url next (query params rejected)
    const byUrl = await service.resolveHistoryImage({ imageUrl: 'https://cdn.example.com/public.png' });
    assert.deepEqual(byUrl, { source: 'url', url: 'https://cdn.example.com/public.png' });
    const unsafeUrl = await service.resolveHistoryImage({ imageUrl: 'https://cdn.example.com/x.png?token=abc' });
    assert.equal(unsafeUrl.source, 'missing');

    // 3. legacy record without providerId defaults to sta1n-nai and uses local sta1n key
    const legacy = await service.resolveHistoryImage({ id: 'job-legacy' }, { keys: { 'sta1n-nai': 'local-sta1n-key' } });
    assert.deepEqual(legacy, { source: 'driver-job', providerId: 'sta1n-nai', jobId: 'job-legacy' });

    // 4. never fetch cross-provider records with another provider's new key
    const cross = await service.resolveHistoryImage({ providerId: 'other', id: 'job-other' }, {
        key: 'other-key', providerId: 'other'
    });
    assert.equal(cross.source, 'missing');
    const wrongKey = await service.resolveHistoryImage({ id: 'job-legacy' }, { keys: { other: 'other-key' } });
    assert.equal(wrongKey.source, 'missing');
});

test('generate handles submit-immediate done/failed without extra GET polls, and service owns retries', async () => {
    let pollsDone = 0;
    const serviceDone = createImageGenerationService({
        providers: { p: { id: 'p', driver: 'd', baseUrl: 'https://x.example' } },
        drivers: {
            d: {
                submit: async () => ({ id: 'j-done', status: 'done', base64: btoa('immediate') }),
                poll: async () => { pollsDone++; return { status: 'done' }; }
            }
        },
        assets: null
    });
    const rDone = await serviceDone.generate({ providerId: 'p', prompt: 'x' });
    assert.equal(rDone.status, 'done');
    assert.equal(pollsDone, 0, 'submit already done must not trigger poll');

    let pollsFailed = 0;
    const serviceFailed = createImageGenerationService({
        providers: { p: { id: 'p', driver: 'd' } },
        drivers: {
            d: {
                submit: async () => ({ id: 'j-fail', status: 'failed', error: 'quota exhausted' }),
                poll: async () => { pollsFailed++; return { status: 'done' }; }
            }
        },
        assets: null
    });
    const rFailed = await serviceFailed.generate({ providerId: 'p', prompt: 'x' });
    assert.equal(rFailed.status, 'failed');
    assert.ok(rFailed.error.includes('quota exhausted'));
    assert.equal(pollsFailed, 0, 'submit already failed must not trigger poll');

    // Service tolerates transient poll errors and retries centrally.
    let pollCalls = 0;
    const serviceRetry = createImageGenerationService({
        providers: { p: { id: 'p', driver: 'd' } },
        drivers: {
            d: {
                submit: async () => ({ id: 'j-retry', status: 'queued' }),
                poll: async () => {
                    pollCalls++;
                    if (pollCalls < 3) throw new Error('502 Bad Gateway');
                    return { status: 'done', base64: btoa('ok') };
                }
            }
        },
        assets: null,
        pollIntervalMs: 2
    });
    const rRetry = await serviceRetry.generate({ providerId: 'p', prompt: 'x' });
    assert.equal(rRetry.status, 'done');
    assert.equal(pollCalls, 3);

    // STA1N single-shot driver integrated end-to-end via service: 5 failed attempts -> fail.
    const sta1n = require('../assets/js/image-drivers/sta1n-nai.js');
    let getCount = 0;
    const serviceSta1n = createImageGenerationService({
        providers: { 'sta1n-nai': { id: 'sta1n-nai', driver: 'sta1n-nai', baseUrl: 'https://nai.sta1n.cn' } },
        drivers: { 'sta1n-nai': sta1n },
        assets: null,
        pollIntervalMs: 1,
        fetchImpl: async (url, opts) => {
            if (opts?.method === 'POST') return { ok: true, text: async () => '{"id":"job-t","status":"queued"}' };
            getCount++;
            return { ok: false, status: 502, text: async () => 'Bad Gateway' };
        }
    });
    const rSta1n = await serviceSta1n.generate({ providerId: 'sta1n-nai', key: 'tok', prompt: 'cat' });
    assert.equal(rSta1n.status, 'failed');
    assert.equal(getCount, 5, 'service caps consecutive poll failures at 5');
});

test('persistAsset: false and purpose test/avatar do not write asset store and still return blob', async () => {
    const adapter = createMemoryAdapter();
    const assets = createAssetStore({ storageAdapter: adapter });
    const blobOut = new Blob(['img'], { type: 'image/png' });
    const drivers = { d: { generate: async () => ({ blob: blobOut }) } };
    const service = createImageGenerationService({
        providers: { p: { id: 'p', driver: 'd' } }, drivers, assets
    });

    const byOption = await service.generate({ providerId: 'p', prompt: 'x', persistAsset: false });
    assert.equal(byOption.status, 'done');
    assert.equal(byOption.assetId, '');
    assert.equal(byOption.blob, blobOut);

    const byPurpose = await service.generate({ providerId: 'p', prompt: 'x', purpose: 'avatar' });
    assert.equal(byPurpose.assetId, '');
    assert.equal(adapter.map.size, 0, 'no orphan assets written to IndexedDB');

    const defaultPersist = await service.generate({ providerId: 'p', prompt: 'x', purpose: 'chat' });
    assert.ok(defaultPersist.assetId);
});

test('resolveHistoryImage handles legacy relative URLs, public sta1n URLs and protected content paths', async () => {
    const service = createImageGenerationService({
        providers: { 'sta1n-nai': { id: 'sta1n-nai', key: 'tok' } },
        drivers: {},
        assets: null
    });

    // Public URL on nai.sta1n.cn is returned directly as url, not treated as private job.
    const pub = await service.resolveHistoryImage({ imageUrl: 'https://nai.sta1n.cn/images/public-cat.png' });
    assert.deepEqual(pub, { source: 'url', url: 'https://nai.sta1n.cn/images/public-cat.png' });

    // Public URL with benign non-credential query (e.g. ?v=2 or ?nocache=1) still allowed.
    const pubQuery = await service.resolveHistoryImage({ providerId: 'other', imageUrl: 'https://cdn.example.com/p.png?v=2' });
    assert.deepEqual(pubQuery, { source: 'url', url: 'https://cdn.example.com/p.png?v=2' });

    // Legacy relative protected content path resolved to original sta1n origin and recovered via local job.
    const legacyRel = await service.resolveHistoryImage(
        { imageUrl: '/api/jobs/job-legacy-99/content?token=old-token' },
        { keys: { 'sta1n-nai': 'local-tok' } }
    );
    assert.deepEqual(legacyRel, { source: 'driver-job', providerId: 'sta1n-nai', jobId: 'job-legacy-99' });

    // Legacy relative path with saved.id and token removed (as persisted by sanitizer).
    const sanitizedRel = await service.resolveHistoryImage(
        { id: 'job-abc', imageUrl: '/api/jobs/job-abc/content' },
        { keys: { 'sta1n-nai': 'local-tok' } }
    );
    assert.equal(sanitizedRel.source, 'driver-job');

    // Without local key, private task content cannot be shown directly as public URL.
    const noKey = await createImageGenerationService({ providers: {}, drivers: {}, assets: null })
        .resolveHistoryImage({ imageUrl: 'https://nai.sta1n.cn/api/jobs/j1/content' }, { keys: {} });
    assert.equal(noKey.source, 'missing');

    // Signed public CDN URL with non-credential signature? Credential params like X-Amz-Signature -> not leaked.
    const signedUrl = await service.resolveHistoryImage({ imageUrl: 'https://cdn.example.com/a.png?token=secret123' });
    assert.notEqual(signedUrl.source, 'url');
});

test('Major 6: sanitizeImageRecord strips URL userinfo and resolveHistoryImage restricts local-token recovery', async () => {
    const service = createImageGenerationService({
        providers: { 'sta1n-nai': { id: 'sta1n-nai', baseUrl: 'https://nai.sta1n.cn' } },
        drivers: {},
        assets: null
    });

    const sanitized = service.sanitizeImageRecord({
        imageUrl: 'https://user:supersecret@nai.sta1n.cn/api/jobs/job-42/content?token=abc#frag'
    });
    assert.equal(sanitized.imageUrl, 'https://nai.sta1n.cn/api/jobs/job-42/content');
    assert.ok(!sanitized.imageUrl.includes('user') && !sanitized.imageUrl.includes('supersecret'));

    const sanitizedProtocolRel = service.sanitizeImageRecord({
        imageUrl: '//user:supersecret@cdn.example.com/path/pic.png?token=abc#frag'
    });
    assert.equal(sanitizedProtocolRel.imageUrl, '//cdn.example.com/path/pic.png');
    assert.ok(!sanitizedProtocolRel.imageUrl.includes('user') && !sanitizedProtocolRel.imageUrl.includes('supersecret'));

    // imageUrl present and matching original sta1n protected task path -> local-token recovery.
    const matched = await service.resolveHistoryImage(
        { id: 'other-id', imageUrl: 'https://nai.sta1n.cn/api/jobs/url-job/content?token=expired' },
        { keys: { 'sta1n-nai': 'local-key' } }
    );
    assert.deepEqual(matched, { source: 'driver-job', providerId: 'sta1n-nai', jobId: 'url-job' });

    // imageUrl present on non-protected private/credential URL -> never fall back to saved.id.
    const protectedWithForeignUrl = await service.resolveHistoryImage(
        { id: 'saved-id-1', imageUrl: 'https://nai.sta1n.cn/api/jobs/job-1?token=expired&extra=/api/jobs/fake' },
        { keys: { 'sta1n-nai': 'local-key' } }
    );
    assert.equal(protectedWithForeignUrl.source, 'driver-job');
    assert.equal(protectedWithForeignUrl.jobId, 'job-1');

    const nonProtectedWithId = await service.resolveHistoryImage(
        { id: 'saved-id-2', imageUrl: 'https://evil.example.com/not-a-job' },
        { keys: { 'sta1n-nai': 'local-key' } }
    );
    assert.notEqual(nonProtectedWithId.source, 'driver-job');

    const credentialCdnWithId = await service.resolveHistoryImage(
        { id: 'saved-id-3', imageUrl: 'https://cdn.example.com/pic.png?token=expired' },
        { keys: { 'sta1n-nai': 'local-key' } }
    );
    assert.equal(credentialCdnWithId.source, 'missing');

    // Only records without imageUrl keep saved.id fallback.
    const legacyNoUrl = await service.resolveHistoryImage(
        { id: 'legacy-only-id' },
        { keys: { 'sta1n-nai': 'local-key' } }
    );
    assert.deepEqual(legacyNoUrl, { source: 'driver-job', providerId: 'sta1n-nai', jobId: 'legacy-only-id' });

    // Non-empty imageUrl that fails URL parsing must return missing, never fall back to saved.id.
    for (const badUrl of ['not a valid url', 'http://[bad-ipv6', '//']) {
        const unresolvable = await service.resolveHistoryImage(
            { id: 'saved-id-bad-url', imageUrl: badUrl },
            { keys: { 'sta1n-nai': 'local-key' } }
        );
        assert.equal(unresolvable.source, 'missing', `unresolvable imageUrl ${badUrl} must be missing`);
    }
});

test('Major 8: poll loop aborts in-flight poll at deadline and rejects late results', async () => {
    // Case A: poll ignores the passed signal and resolves done after the deadline.
    let abortObserved = false;
    const serviceLate = createImageGenerationService({
        providers: { p: { id: 'p', driver: 'd' } },
        drivers: {
            d: {
                submit: async () => ({ id: 'j-late', status: 'queued' }),
                poll: async (_id, { signal }) => new Promise(resolve => {
                    signal.addEventListener('abort', () => { abortObserved = true; });
                    setTimeout(() => resolve({ status: 'done', base64: btoa('late') }), 120);
                })
            }
        },
        assets: null,
        pollIntervalMs: 5
    });
    const started = Date.now();
    const rLate = await serviceLate.generate({ providerId: 'p', prompt: 'x', timeoutMs: 40 });
    assert.equal(rLate.status, 'failed');
    assert.match(rLate.error, /超时/);
    assert.ok(Date.now() - started < 110, 'must not wait for the late poll to resolve');
    assert.equal(abortObserved, true, 'deadline must abort the in-flight poll request');

    // Case B: poll honors signal abort and rejects on abort.
    const serviceAbort = createImageGenerationService({
        providers: { p: { id: 'p', driver: 'd' } },
        drivers: {
            d: {
                submit: async () => ({ id: 'j-abort', status: 'queued' }),
                poll: async (_id, { signal }) => new Promise((_resolve, reject) => {
                    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
                })
            }
        },
        assets: null,
        pollIntervalMs: 5
    });
    const rAbort = await serviceAbort.generate({ providerId: 'p', prompt: 'x', timeoutMs: 30 });
    assert.equal(rAbort.status, 'failed');
    assert.match(rAbort.error, /超时/);

    // Case C: poll ignores signal entirely and user cancels via request.signal -> immediate ABORTED.
    const serviceUserCancel = createImageGenerationService({
        providers: { p: { id: 'p', driver: 'd' } },
        drivers: {
            d: {
                submit: async () => ({ id: 'j-user-cancel', status: 'queued' }),
                poll: () => new Promise(() => {})
            }
        },
        assets: null,
        pollIntervalMs: 5
    });
    const controller = new AbortController();
    const startedCancel = Date.now();
    const cancelPromise = serviceUserCancel.generate({
        providerId: 'p', prompt: 'x', timeoutMs: 60000, signal: controller.signal
    });
    setTimeout(() => controller.abort(), 20);
    const rCancel = await cancelPromise;
    assert.equal(rCancel.code, 'ABORTED');
    assert.ok(Date.now() - startedCancel < 1000, 'user abort must not wait for the deadline or a hung poll');
});

test('generate 将 inputImage 透传给支持图生图的异步驱动', async () => {
    const seen = [];
    const drivers = {
        comfyEdit: {
            submit: async (payload) => {
                seen.push({ inputImage: payload.inputImage, prompt: payload.prompt });
                return { id: 'job-i2i', status: 'queued' };
            },
            poll: async () => ({ status: 'done', blob: new Blob(['edited'], { type: 'image/png' }) })
        }
    };
    const providers = { p_edit: { id: 'p_edit', driver: 'comfyEdit' } };
    const service = createImageGenerationService({ providers, drivers });
    const dataUrl = 'data:image/png;base64,AAAA';
    const result = await service.generate({ providerId: 'p_edit', prompt: '编辑指令', inputImage: dataUrl, fresh: true });
    assert.equal(result.status, 'done');
    assert.equal(result.providerId, 'p_edit');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].inputImage, dataUrl);
    assert.equal(seen[0].prompt, '编辑指令');
});

test('统一超时覆盖 submit 与 resolveImage，并区分超时与用户取消', async () => {
    // 1. submit 挂起超时 -> failed 且非 ABORTED
    const svcSubmitTimeout = createImageGenerationService({
        providers: { p: { id: 'p', driver: 'd' } },
        drivers: {
            d: {
                submit: () => new Promise(() => {}),
                poll: async () => ({ status: 'queued' })
            }
        },
        assets: null
    });
    const rSubmitTimeout = await svcSubmitTimeout.generate({ providerId: 'p', prompt: 'x', timeoutMs: 25, fresh: true });
    assert.equal(rSubmitTimeout.status, 'failed');
    assert.match(rSubmitTimeout.error, /超时/);
    assert.notEqual(rSubmitTimeout.code, 'ABORTED');

    // 2. resolveImage 挂起超时 -> failed 且非 ABORTED
    const svcResolveTimeout = createImageGenerationService({
        providers: { p: { id: 'p', driver: 'd' } },
        drivers: {
            d: {
                submit: async () => ({ id: 'j-res', status: 'queued' }),
                poll: async () => ({ id: 'j-res', status: 'done', imageUrl: 'https://example.com/out.png' }),
                resolveImage: () => new Promise(() => {})
            }
        },
        assets: null,
        pollIntervalMs: 5
    });
    const rResolveTimeout = await svcResolveTimeout.generate({ providerId: 'p', prompt: 'x', timeoutMs: 30, fresh: true });
    assert.equal(rResolveTimeout.status, 'failed');
    assert.match(rResolveTimeout.error, /超时/);
    assert.notEqual(rResolveTimeout.code, 'ABORTED');

    // 3. submit 挂起时用户取消 -> ABORTED
    const controller = new AbortController();
    const cancelPromise = svcSubmitTimeout.generate({ providerId: 'p', prompt: 'x', timeoutMs: 60000, signal: controller.signal, fresh: true });
    setTimeout(() => controller.abort(), 15);
    const rUserAbort = await cancelPromise;
    assert.equal(rUserAbort.code, 'ABORTED');

    // 4. 错误消息脱敏 comfyOrgApiKey
    const svcLeak = createImageGenerationService({
        providers: { p: { id: 'p', driver: 'd', params: { comfyOrgApiKey: 'comfyui-leak-check-123' } } },
        drivers: {
            d: {
                submit: async () => { throw new Error('failed with comfyui-leak-check-123'); },
                poll: async () => ({ status: 'done' })
            }
        },
        assets: null
    });
    const rLeak = await svcLeak.generate({ providerId: 'p', prompt: 'x', fresh: true });
    assert.equal(rLeak.status, 'failed');
    assert.doesNotMatch(rLeak.error, /comfyui-leak-check-123/);

    // 5. 轮询间隔内超时 -> failed 且非 ABORTED（不能误报为用户取消）
    const svcSleepTimeout = createImageGenerationService({
        providers: { p: { id: 'p', driver: 'd' } },
        drivers: {
            d: {
                submit: async () => ({ id: 'j-sleep', status: 'queued' }),
                poll: async () => ({ id: 'j-sleep', status: 'running' })
            }
        },
        assets: null,
        pollIntervalMs: 500
    });
    const rSleepTimeout = await svcSleepTimeout.generate({ providerId: 'p', prompt: 'x', timeoutMs: 30, fresh: true });
    assert.equal(rSleepTimeout.status, 'failed');
    assert.match(rSleepTimeout.error, /超时/);
    assert.notEqual(rSleepTimeout.code, 'ABORTED');

    // 6. Basic 鉴权兜底脱敏派生 token 与明文密码
    const rawBasic = 'alice:hiddenpass999';
    const b64Basic = Buffer.from(rawBasic, 'utf8').toString('base64');
    const svcBasicLeak = createImageGenerationService({
        providers: { p: { id: 'p', driver: 'd', authType: 'basic', key: rawBasic } },
        drivers: {
            d: {
                submit: async () => { throw new Error(`leak ${b64Basic} and hiddenpass999`); },
                poll: async () => ({ status: 'done' })
            }
        },
        assets: null
    });
    const rBasicLeak = await svcBasicLeak.generate({ providerId: 'p', prompt: 'x', fresh: true });
    assert.equal(rBasicLeak.status, 'failed');
    assert.doesNotMatch(rBasicLeak.error, new RegExp(b64Basic));
    assert.doesNotMatch(rBasicLeak.error, /hiddenpass999/);

    // 7. 模拟浏览器无 Buffer 环境时，Basic <base64> 中的 UTF-8（中文）密码仍能正确脱敏
    const utf8Pass = '测试密码999';
    const utf8Basic = `alice:${utf8Pass}`;
    const utf8B64 = Buffer.from(utf8Basic, 'utf8').toString('base64');
    const origBuffer = globalThis.Buffer;
    try {
        globalThis.Buffer = undefined;
        const svcUtf8Leak = createImageGenerationService({
            providers: { p: { id: 'p', driver: 'd', authType: 'basic', key: `Basic ${utf8B64}` } },
            drivers: {
                d: {
                    submit: async () => { throw new Error(`leak ${utf8B64} and ${utf8Pass}`); },
                    poll: async () => ({ status: 'done' })
                }
            },
            assets: null
        });
        const rUtf8Leak = await svcUtf8Leak.generate({ providerId: 'p', prompt: 'x', fresh: true });
        assert.equal(rUtf8Leak.status, 'failed');
        assert.doesNotMatch(rUtf8Leak.error, new RegExp(utf8B64));
        assert.ok(!rUtf8Leak.error.includes(utf8Pass), `UTF-8 password leaked: ${rUtf8Leak.error}`);
    } finally {
        globalThis.Buffer = origBuffer;
    }
});
