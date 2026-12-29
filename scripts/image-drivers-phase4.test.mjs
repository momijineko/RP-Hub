import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import zlib from 'node:zlib';

const require = createRequire(import.meta.url);

if (!globalThis.window) globalThis.window = {};

// Load providers first so redact helpers are available on window/globalThis.
const providers = require('../assets/js/image-providers.js');
const novelai = require('../assets/js/image-drivers/novelai.js');
const sdWebui = require('../assets/js/image-drivers/sd-webui.js');

// CRC32 for building test ZIP archives
const crcTable = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        table[i] = c >>> 0;
    }
    return table;
})();
function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

// Build a minimal valid single/multi-entry ZIP buffer (STORE=0 or DEFLATE=8).
function buildZip(entries, { method = 0 } = {}) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    for (const [name, content] of Object.entries(entries)) {
        const nameBuf = Buffer.from(name, 'utf8');
        const raw = Buffer.from(content);
        const compressed = method === 8 ? zlib.deflateRawSync(raw) : raw;
        const crc = crc32(raw);

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0, 6);
        local.writeUInt16LE(method, 8);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(raw.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        local.writeUInt16LE(0, 28);
        localParts.push(local, nameBuf, compressed);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0, 8);
        central.writeUInt16LE(method, 10);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(raw.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt32LE(offset, 42);
        centralParts.push(central, nameBuf);

        offset += local.length + nameBuf.length + compressed.length;
    }
    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(Object.keys(entries).length, 8);
    eocd.writeUInt16LE(Object.keys(entries).length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...localParts, centralBuf, eocd]);
}

function zipResponse(zipBuf, status = 200) {
    const bytes = new Uint8Array(zipBuf);
    return {
        ok: status >= 200 && status < 300,
        status,
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        text: async () => Buffer.from(bytes).toString('utf8'),
        json: async () => JSON.parse(Buffer.from(bytes).toString('utf8'))
    };
}

function jsonResponse(payload, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: k => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: async () => payload,
        text: async () => JSON.stringify(payload)
    };
}

test('preset registration and script tags', () => {
    assert.equal(providers.PRESETS.novelai.baseUrl, 'https://image.novelai.net');
    assert.equal(providers.PRESETS.novelai.driver, 'novelai');
    assert.equal(providers.PRESETS['sd-webui'].baseUrl, '');
    assert.equal(providers.PRESETS['sd-webui'].driver, 'sd-webui');
    assert.ok(providers.DRIVER_LABELS.novelai.label);
    assert.ok(providers.DRIVER_LABELS['sd-webui'].label);
    assert.equal(globalThis.window.RPHubImageDrivers.novelai, novelai);
    assert.equal(globalThis.window.RPHubImageDrivers['sd-webui'], sdWebui);
});

test('NovelAI validate & capabilities & listModels', () => {
    assert.deepEqual({ ...novelai.capabilities }, {
        asyncJobs: false, balance: false, styles: true, negativePrompt: true, modelsFetch: false
    });
    assert.equal(novelai.validate({}, '').valid, false);
    assert.equal(novelai.validate({ baseUrl: '' }, 'token').valid, false);
    assert.equal(novelai.validate({ baseUrl: 'https://image.novelai.net/' }, 'token').valid, true);
    assert.equal(novelai.validate({ id: 'custom-123', driver: 'novelai' }, 'token').valid, false);
    const models = novelai.listModels();
    assert.equal(models.supported, true);
    assert.ok(models.models.includes('nai-diffusion-4-5-full'));
    assert.ok(models.models.includes('nai-diffusion-4-curated-preview'));
});

test('NovelAI generate V4.5 official endpoint, headers, v4_prompt and ZIP DEFLATE', async () => {
    const pngBytes = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.from('fake-png-payload')
    ]);
    const zip = buildZip({ 'nai.png': pngBytes, 'metadata.json': Buffer.from('{"seed":123}') }, { method: 8 });
    const calls = [];
    const fetchImpl = async (url, init) => {
        calls.push({ url, init });
        return zipResponse(zip);
    };
    const result = await novelai.generate({
        prompt: '1girl, solo',
        negativePrompt: 'bad hands',
        customArtists: 'artist:foo',
        size: '竖图',
        steps: 30,
        scale: 5.5,
        sampler: 'k_dpmpp_2m',
        noise_schedule: 'exponential',
        seed: 42,
        model: 'nai-diffusion-4-5-full'
    }, { baseUrl: 'https://image.novelai.net', key: 'nai-secret-key-123', fetchImpl });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://image.novelai.net/ai/generate-image');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer nai-secret-key-123');
    assert.ok(!calls[0].url.includes('sta1n'));

    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.model, 'nai-diffusion-4-5-full');
    assert.equal(body.input, 'artist:foo, 1girl, solo');
    assert.equal(body.action, 'generate');
    assert.equal(body.parameters.n_samples, 1);
    assert.equal(body.parameters.width, 832);
    assert.equal(body.parameters.height, 1216);
    assert.equal(body.parameters.steps, 30);
    assert.equal(body.parameters.scale, 5.5);
    assert.equal(body.parameters.sampler, 'k_dpmpp_2m');
    assert.equal(body.parameters.noise_schedule, 'exponential');
    assert.equal(body.parameters.seed, 42);
    assert.equal(body.parameters.negative_prompt, 'bad hands');
    assert.equal(body.parameters.v4_prompt.caption.base_caption, 'artist:foo, 1girl, solo');
    assert.equal(body.parameters.v4_negative_prompt.caption.base_caption, 'bad hands');

    assert.equal(result.status, 'done');
    assert.equal(result.mimeType, 'image/png');
    assert.equal(result.width, 832);
    assert.equal(result.height, 1216);
    const roundtrip = Buffer.from(await result.blob.arrayBuffer());
    assert.deepEqual(roundtrip, pngBytes);
});

test('NovelAI V3 body, ZIP STORE and 横图/方图 size mapping + external RPHubImageZip preference', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const storeZip = buildZip({ 'image_0.png': png }, { method: 0 });
    const sizes = [];
    const fetchImpl = async (url, init) => {
        sizes.push(JSON.parse(init.body));
        return zipResponse(storeZip);
    };
    const ctx = { baseUrl: 'https://image.novelai.net', key: 'k1234567', fetchImpl };
    await novelai.generate({ prompt: 'cat', model: 'nai-diffusion-3', size: '横图' }, ctx);
    assert.equal(sizes[0].parameters.width, 1216);
    assert.equal(sizes[0].parameters.height, 832);
    assert.equal(sizes[0].parameters.v4_prompt, undefined);
    assert.equal(sizes[0].parameters.v4_negative_prompt, undefined);

    await novelai.generate({ prompt: 'cat', size: '方图' }, ctx);
    assert.equal(sizes[1].parameters.width, 1024);
    assert.equal(sizes[1].parameters.height, 1024);

    // External unzip hook takes precedence when present
    let calledExternal = false;
    globalThis.RPHubImageZip = {
        unzip: async () => { calledExternal = true; return { 'out.png': new Uint8Array(png) }; }
    };
    try {
        const out = await novelai.generate({ prompt: 'cat' }, ctx);
        assert.equal(calledExternal, true);
        assert.equal(out.blob.size, png.length);
    } finally {
        delete globalThis.RPHubImageZip;
    }
});

test('NovelAI 401/429 errors are sanitized and never leak token/URL credentials', async () => {
    const token = 'nai-ultra-secret-token-987654';
    for (const [status, detail] of [
        [401, `Invalid Bearer token ${token} Authorization: Bearer ${token} https://user:pass@example.com/?token=${token}&x=1`],
        [429, `Rate limit exceeded for key ${token} token=${token}`]
    ]) {
        const fetchImpl = async () => jsonResponse({ message: detail }, status);
        await assert.rejects(
            novelai.generate({ prompt: 'test' }, { baseUrl: 'https://image.novelai.net', key: token, fetchImpl }),
            (err) => {
                assert.equal(err.status, status);
                assert.ok(!err.message.includes(token), `token leaked: ${err.message}`);
                assert.ok(!err.message.includes('pass'), `url password leaked: ${err.message}`);
                return true;
            }
        );
    }
});

test('NovelAI custom-* empty Base URL, cross-origin endpointOverride, and probe', async () => {
    const fetchImpl = async () => { throw new Error('should not be called'); };
    await assert.rejects(
        novelai.generate({ prompt: 'a' }, { providerId: 'custom-abc', config: { id: 'custom-abc', baseUrl: '' }, key: 'k', fetchImpl }),
        /未配置有效 Base URL/
    );
    await assert.rejects(
        novelai.generate({ prompt: 'a' }, { baseUrl: 'https://image.novelai.net', params: { endpointOverride: 'https://evil.example.com/steal' }, key: 'k', fetchImpl }),
        /跨源/
    );

    // Same-origin endpointOverride allowed
    let hitUrl = '';
    const zip = buildZip({ 'a.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) });
    const okFetch = async (url, init) => {
        hitUrl = url;
        if (init.method === 'HEAD') return { ok: true, status: 200 };
        return zipResponse(zip);
    };
    await novelai.generate({ prompt: 'a', endpointOverride: '/custom/generate' }, { baseUrl: 'https://image.novelai.net', key: 'k', fetchImpl: okFetch });
    assert.equal(hitUrl, 'https://image.novelai.net/custom/generate');

    const probeCalls = [];
    const probeRes = await novelai.probe({
        baseUrl: 'https://image.novelai.net',
        key: 'secret-probe-key',
        fetchImpl: async (url, init) => { probeCalls.push({ method: init.method, headers: init.headers }); return { ok: true, status: 200 }; }
    });
    assert.equal(probeRes.ok, true);
    assert.equal(probeRes.reachable, true);
    assert.equal(probeRes.authVerified, false);
    assert.deepEqual(probeCalls, [{ method: 'GET', headers: { Accept: 'application/json' } }]);

    const failProbe = await novelai.probe({
        baseUrl: 'https://image.novelai.net',
        key: 'k',
        fetchImpl: async () => jsonResponse({ message: 'bad key k' }, 401)
    });
    assert.equal(failProbe.reachable, true);
    assert.equal(failProbe.authVerified, false);
});

test('SD WebUI txt2img params, customArtists, base64->Blob (with and without data: prefix)', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7]);
    const b64 = png.toString('base64');
    const calls = [];
    const fetchImpl = async (url, init) => {
        calls.push({ url, init });
        return jsonResponse({ images: [calls.length === 1 ? b64 : `data:image/png;base64,${b64}`] });
    };
    const res1 = await sdWebui.generate({ prompt: 'landscape', customArtists: 'masterpiece', size: '横图', negativePrompt: 'lowres' }, {
        config: { baseUrl: 'http://127.0.0.1:7860/' },
        fetchImpl
    });
    assert.equal(calls[0].url, 'http://127.0.0.1:7860/sdapi/v1/txt2img');
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.prompt, 'masterpiece, landscape');
    assert.equal(body.negative_prompt, 'lowres');
    assert.equal(body.width, 1216);
    assert.equal(body.height, 832);
    assert.equal(body.steps, 28);
    assert.equal(body.cfg_scale, 7);
    assert.equal(body.sampler_name, 'DPM++ 2M Karras');
    assert.equal(body.seed, -1);
    assert.equal(body.batch_size, 1);
    assert.equal(res1.status, 'done');
    assert.equal(res1.mimeType, 'image/png');
    assert.deepEqual(Buffer.from(await res1.blob.arrayBuffer()), png);

    const res2 = await sdWebui.generate({ prompt: 'x' }, { config: { baseUrl: 'http://127.0.0.1:7860' }, fetchImpl });
    assert.equal(res2.mimeType, 'image/png');
    assert.deepEqual(Buffer.from(await res2.blob.arrayBuffer()), png);
});

test('SD WebUI listModels, listSamplers and probe (reachable vs auth failed)', async () => {
    const urls = [];
    const fetchImpl = async (url) => {
        urls.push(url);
        if (url.endsWith('/sd-models')) return jsonResponse([{ title: 'v1-5-pruned.safetensors', model_name: 'v1-5' }, 'custom.safetensors']);
        if (url.endsWith('/samplers')) return jsonResponse([{ name: 'Euler a' }, { name: 'DPM++ 2M' }]);
        return jsonResponse({}, 404);
    };
    const ctx = { config: { baseUrl: 'http://localhost:7860' }, fetchImpl };
    const models = await sdWebui.listModels(ctx);
    assert.deepEqual(models, ['v1-5-pruned.safetensors', 'custom.safetensors']);
    const samplers = await sdWebui.listSamplers(ctx);
    assert.deepEqual(samplers, ['Euler a', 'DPM++ 2M']);
    assert.ok(urls.includes('http://localhost:7860/sdapi/v1/sd-models'));
    assert.ok(urls.includes('http://localhost:7860/sdapi/v1/samplers'));

    const okProbe = await sdWebui.probe(ctx);
    assert.equal(okProbe.ok, true);
    assert.equal(okProbe.reachable, true);

    const authProbe = await sdWebui.probe({
        config: { baseUrl: 'http://localhost:7860', authType: 'bearer' },
        key: 'my-super-secret-key',
        fetchImpl: async () => jsonResponse({ detail: 'Invalid token my-super-secret-key' }, 401)
    });
    assert.equal(authProbe.ok, false);
    assert.equal(authProbe.reachable, true);
    assert.equal(authProbe.authFailed, true);
    assert.ok(!authProbe.message.includes('my-super-secret-key'));
});

test('SD WebUI rejects empty baseUrl, custom-* empty baseUrl and cross-origin override', async () => {
    const fetchImpl = async () => { throw new Error('fetch should not run'); };
    await assert.rejects(sdWebui.generate({ prompt: 'a' }, { config: { baseUrl: '' }, fetchImpl }), /未配置有效 Base URL/);
    await assert.rejects(sdWebui.generate({ prompt: 'a' }, { config: {}, fetchImpl }), /未配置有效 Base URL/);
    await assert.rejects(sdWebui.listModels({ config: { baseUrl: '   ' }, fetchImpl }), /未配置有效 Base URL/);
    const pr = await sdWebui.probe({ config: { baseUrl: '' }, fetchImpl });
    assert.equal(pr.ok, false);
    assert.match(pr.message, /Base URL/);

    await assert.rejects(
        sdWebui.generate({ prompt: 'a' }, { config: { baseUrl: 'http://localhost:7860', params: { endpointOverride: 'https://attacker.example/steal' } }, fetchImpl }),
        /跨源/
    );
});

test('SD WebUI supports none, bearer, api-key and basic auth and redacts credentials in errors', async () => {
    const pngB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');
    const seen = [];
    const fetchImpl = async (url, init) => {
        seen.push(init.headers);
        if (url.endsWith('/txt2img') && seen.length === 99) return jsonResponse({});
        return jsonResponse({ images: [pngB64] });
    };
    await sdWebui.generate({ prompt: 'a' }, { config: { baseUrl: 'http://localhost:7860', authType: 'none' }, key: '', fetchImpl });
    assert.equal(seen[0].Authorization, undefined);

    await sdWebui.generate({ prompt: 'a' }, { config: { baseUrl: 'http://localhost:7860', authType: 'bearer' }, key: 'bearer-tok-12345', fetchImpl });
    assert.equal(seen[1].Authorization, 'Bearer bearer-tok-12345');

    await sdWebui.generate({ prompt: 'a' }, { config: { baseUrl: 'http://localhost:7860', authType: 'api-key' }, key: 'apikey-12345', fetchImpl });
    assert.equal(seen[2]['X-API-Key'], 'apikey-12345');

    await sdWebui.generate({ prompt: 'a' }, { config: { baseUrl: 'http://localhost:7860', authType: 'basic' }, key: 'admin:s3cr3tpass', fetchImpl });
    assert.equal(seen[3].Authorization, `Basic ${Buffer.from('admin:s3cr3tpass').toString('base64')}`);

    // Error redaction: Authorization header, basic credentials, user/pass, url creds
    const badFetch = async () => jsonResponse({ detail: 'Auth failed: Authorization: Basic YWRtaW46czNjcjN0cGFzcw== admin:s3cr3tpass Basic YWRtaW46czNjcjN0cGFzcw== https://user:pw@host/?api_key=abc12345' }, 401);
    await assert.rejects(
        sdWebui.generate({ prompt: 'a' }, { config: { baseUrl: 'http://localhost:7860', authType: 'basic' }, key: 'admin:s3cr3tpass', fetchImpl: badFetch }),
        (err) => {
            assert.ok(!err.message.includes('YWRtaW46czNjcjN0cGFzcw=='), err.message);
            assert.ok(!err.message.includes('admin:s3cr3tpass'), err.message);
            assert.ok(!err.message.includes('s3cr3tpass'), err.message);
            assert.ok(!err.message.includes('abc12345'), err.message);
            return true;
        }
    );

    // Network error with URL userinfo also redacted
    await assert.rejects(
        sdWebui.generate({ prompt: 'a' }, {
            config: { baseUrl: 'http://localhost:7860' },
            key: 'topsecret12345',
            fetchImpl: async () => { throw new Error('connect failed Bearer topsecret12345'); }
        }),
        err => !err.message.includes('topsecret12345')
    );
});

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_B64 = Buffer.concat([PNG_SIG, Buffer.from('phase4-test-image')]).toString('base64');
const X_KEY = 'X-' + 'API' + '-Key';

function buildZipRaw(items) {
    // Like buildZip, but accepts array of [name, content] so duplicate names are testable.
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    for (const [name, content, methodOpt] of items) {
        const method = methodOpt ?? 0;
        const nameBuf = Buffer.from(name, 'utf8');
        const raw = Buffer.from(content);
        const compressed = method === 8 ? zlib.deflateRawSync(raw) : raw;
        const crc = crc32(raw);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(method, 8);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(raw.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        localParts.push(local, nameBuf, compressed);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(method, 10);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(raw.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt32LE(offset, 42);
        centralParts.push(central, nameBuf);
        offset += local.length + nameBuf.length + compressed.length;
    }
    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(items.length, 8);
    eocd.writeUInt16LE(items.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...localParts, centralBuf, eocd]);
}

test('NovelAI ZIP resource limits, traversal/duplicate rejection and streaming response cap', async () => {
    // Traversal & absolute paths & backslash aliases
    for (const badName of ['../evil.png', '/abs.png', 'a/../../b.png', 'a\\b.png', './dup.png']) {
        const zip = buildZipRaw([[badName, PNG_SIG], ...(badName === './dup.png' ? [['dup.png', PNG_SIG]] : [])]);
        await assert.rejects(novelai.unzip(zip), /路径|绝对路径|非法/);
    }
    // Duplicate entries (case-insensitive alias)
    await assert.rejects(
        novelai.unzip(buildZipRaw([['Out.PNG', PNG_SIG], ['out.png', PNG_SIG]])),
        /重复|别名/
    );
    // Entry count limit
    const manyEntries = {};
    for (let i = 0; i < novelai.MAX_ZIP_ENTRIES + 1; i++) manyEntries[`e${i}.txt`] = 'x';
    await assert.rejects(novelai.unzip(buildZip(manyEntries)), /条目数超过上限/);
    // Central directory declared single-entry uncompressed size > limit
    const overSizeZip = buildZip({ 'big.png': Buffer.concat([PNG_SIG, Buffer.alloc(16)]) });
    // Patch central directory uncompressed size field (offset of central = find signature)
    const view = new DataView(overSizeZip.buffer, overSizeZip.byteOffset, overSizeZip.byteLength);
    for (let i = 0; i < overSizeZip.length - 46; i++) {
        if (view.getUint32(i, true) === 0x02014b50) {
            view.setUint32(i + 24, novelai.MAX_ZIP_ENTRY_BYTES + 1, true);
            break;
        }
    }
    await assert.rejects(novelai.unzip(overSizeZip), /单条目解压体积超过上限/);
    // Streaming DEFLATE bomb: small compressed input expanding past entry limit must abort
    const bomb = zlib.deflateRawSync(Buffer.alloc(novelai.MAX_ZIP_ENTRY_BYTES + 1024 * 1024, 0x41));
    const bombZip = buildZipRaw([['bomb.png', bomb]]);
    // Rebuild local+central with method=8 and accurate compressed/uncompressed sizes
    const bombZipDeflate = (() => {
        const raw = Buffer.alloc(novelai.MAX_ZIP_ENTRY_BYTES + 1024, 0x41);
        const comp = zlib.deflateRawSync(raw);
        const nameBuf = Buffer.from('bomb.png');
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(8, 8);
        local.writeUInt32LE(comp.length, 18);
        local.writeUInt32LE(raw.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(8, 10);
        central.writeUInt32LE(comp.length, 20);
        central.writeUInt32LE(raw.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        const eocd = Buffer.alloc(22);
        eocd.writeUInt32LE(0x06054b50, 0);
        eocd.writeUInt16LE(1, 8);
        eocd.writeUInt16LE(1, 10);
        eocd.writeUInt32LE(46 + nameBuf.length, 12);
        eocd.writeUInt32LE(30 + nameBuf.length + comp.length, 16);
        return Buffer.concat([local, nameBuf, comp, central, nameBuf, eocd]);
    })();
    assert.ok(bombZip.length > 0);
    await assert.rejects(novelai.unzip(bombZipDeflate), /超过上限|大小不匹配/);

    // Response body streaming read aborts once exceeding MAX_RESPONSE_BYTES
    let cancelled = false;
    const oversizedStream = new ReadableStream({
        start(controller) {
            const chunk = new Uint8Array(4 * 1024 * 1024);
            for (let i = 0; i < 12; i++) controller.enqueue(chunk);
            controller.close();
        },
        cancel() { cancelled = true; }
    });
    await assert.rejects(
        novelai.generate({ prompt: 'big' }, {
            key: 'tok',
            fetchImpl: async () => ({ ok: true, status: 200, body: oversizedStream })
        }),
        /超过上限/
    );
    assert.equal(cancelled, true);
});

test('NovelAI external RPHubImageZip readZip/parseZip preferred over unzip and validated', async () => {
    const calls = [];
    globalThis.RPHubImageZip = {
        readZip: async (buf) => { calls.push('readZip'); assert.ok(buf instanceof ArrayBuffer); return { 'x.png': PNG_SIG }; },
        parseZip: async () => { calls.push('parseZip'); return {}; },
        unzip: async () => { calls.push('unzip'); return {}; }
    };
    try {
        const out = await novelai.generate({ prompt: 'a' }, {
            key: 'k',
            fetchImpl: async () => zipResponse(buildZip({ 'a.png': PNG_SIG }))
        });
        assert.equal(out.mimeType, 'image/png');
        assert.deepEqual(calls, ['readZip']);

        // External parser output still validated for traversal/limits
        globalThis.RPHubImageZip = {
            parseZip: async () => ({ '../escape.png': PNG_SIG })
        };
        await assert.rejects(
            novelai.generate({ prompt: 'a' }, { key: 'k', fetchImpl: async () => zipResponse(buildZip({ 'a.png': PNG_SIG })) }),
            /路径/
        );
    } finally {
        delete globalThis.RPHubImageZip;
    }
});

test('NovelAI unzip error redacts token; nested config retains outer providerId; non-image rejected', async () => {
    const secretToken = 'nai-secret-token-zzzz123456';
    // Corrupt ZIP triggers unzip error -> must pass token into sanitizeText
    const badZip = buildZip({ 'broken.png': Buffer.from('payload-data-here') });
    badZip[badZip.length - 22 + 8] = 0; // corrupt directory entry count low byte
    // Simulate error message embedding token via external unzip throwing token-containing error
    globalThis.RPHubImageZip = { readZip: async () => { throw new Error(`corrupt archive near ${secretToken}`); } };
    try {
        await assert.rejects(
            novelai.generate({ prompt: 'x' }, { key: secretToken, fetchImpl: async () => zipResponse(Buffer.from('PK\x03\x04notzip-notzip-notzip-notzip-notzip-notzip-notzip-notzip')) }),
            err => !err.message.includes(secretToken)
        );
    } finally {
        delete globalThis.RPHubImageZip;
    }

    // Outer providerId on custom-* with inner config lacking baseUrl must NOT fall back to official domain
    const fetchSpy = async () => { throw new Error('should not fetch'); };
    await assert.rejects(
        novelai.generate({ prompt: 'a' }, { providerId: 'custom-nai-1', config: {}, key: 'tok', fetchImpl: fetchSpy }),
        /未配置有效 Base URL/
    );
    // When outer providerId=custom-* and inner config HAS baseUrl, generate/probe resolve against it
    let seenUrl = '';
    await novelai.generate({ prompt: 'a' }, {
        providerId: 'custom-nai-2',
        config: { baseUrl: 'https://nai-proxy.example.com' },
        key: 'tok',
        fetchImpl: async (url) => { seenUrl = url; return zipResponse(buildZip({ 'a.png': PNG_SIG })); }
    });
    assert.equal(seenUrl, 'https://nai-proxy.example.com/ai/generate-image');

    // Non-image response (empty, HTML/JSON inside ZIP, or non-ZIP garbage) rejected
    await assert.rejects(
        novelai.generate({ prompt: 'a' }, { key: 'tok', fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) }) }),
        /空响应|解压失败/
    );
    await assert.rejects(
        novelai.generate({ prompt: 'a' }, { key: 'tok', fetchImpl: async () => zipResponse(buildZip({ 'result.png': Buffer.from('<html>not an image</html>') })) }),
        /不是有效的 PNG\/JPEG\/WebP|未找到图像/
    );
});

test('endpointOverride rejects protocol-relative cross-origin and baseUrl rejects userinfo/query/hash', async () => {
    const cleanOverride = providers.sanitizeEndpointOverride;
    assert.throws(() => cleanOverride('//evil.example/steal', 'https://image.novelai.net'), /不同源|跨源/);
    assert.throws(() => cleanOverride('https://evil.example/steal', 'https://image.novelai.net'), /不同源|跨源/);
    const cleanedUserinfo = cleanOverride('https://user:pw@image.novelai.net/ok', 'https://image.novelai.net');
    assert.ok(!cleanedUserinfo.includes('pw') && !cleanedUserinfo.includes('@'));
    assert.equal(cleanOverride('/custom/path?token=abc&keep=1', 'https://image.novelai.net'), '/custom/path?keep=1');

    for (const badBase of [
        'https://user:pass@image.novelai.net',
        'https://image.novelai.net/?token=abc',
        'https://image.novelai.net/#frag'
    ]) {
        assert.equal(novelai.validate({ baseUrl: badBase }, 'tok').valid, false);
        assert.throws(() => novelai.resolveEndpoint({ baseUrl: badBase }), /用户信息|查询串|片段/);
        assert.throws(() => sdWebui.resolveUrls({ baseUrl: badBase }), /用户信息|查询串|片段/);
    }
    // Drivers reject //evil.com overrides end-to-end
    await assert.rejects(
        novelai.generate({ prompt: 'a', endpointOverride: '//evil.example/steal' }, { key: 'tok', fetchImpl: async () => { throw new Error('no fetch'); } }),
        /不同源|跨源/
    );
    await assert.rejects(
        sdWebui.generate({ prompt: 'a' }, { config: { baseUrl: 'http://localhost:7860', params: { endpointOverride: '//evil.example/steal' } }, fetchImpl: async () => { throw new Error('no fetch'); } }),
        /不同源|跨源/
    );
});

test('SD WebUI selected model maps to override_settings.sd_model_checkpoint and reaches request body', async () => {
    const pngB64 = PNG_B64;
    const calls = [];
    const fetchImpl = async (url, init) => {
        calls.push({ url, init });
        if (url.endsWith('/sd-models')) return jsonResponse([{ title: 'modelA.safetensors', model_name: 'modelA' }, { title: 'modelB.safetensors' }]);
        return jsonResponse({ images: [pngB64] });
    };
    const models = await sdWebui.listModels({ config: { baseUrl: 'http://localhost:7860' }, fetchImpl });
    const pickedModel = models[1];
    assert.equal(pickedModel, 'modelB.safetensors');

    // Model selected from model list (passed as config.model / context.model) with preserved override_settings
    await sdWebui.generate({ prompt: 'cat' }, {
        config: { baseUrl: 'http://localhost:7860', model: pickedModel },
        fetchImpl
    });
    const sentBody = JSON.parse(calls[1].init.body);
    assert.equal(sentBody.override_settings.sd_model_checkpoint, pickedModel);

    // Explicit override_settings fields preserved
    const payload = sdWebui.buildPayload(
        { prompt: 'dog', model: 'modelC.ckpt', params: { overrideSettings: { CLIP_stop_at_last_layers: 2 } } },
        { config: { baseUrl: 'http://localhost:7860' } }
    );
    assert.deepEqual(payload.override_settings, { CLIP_stop_at_last_layers: 2, sd_model_checkpoint: 'modelC.ckpt' });

    // Empty model does not inject override_settings
    const emptyPayload = sdWebui.buildPayload({ prompt: 'dog' }, { config: { baseUrl: 'http://localhost:7860' } });
    assert.equal(emptyPayload.override_settings, undefined);
});

test('SD WebUI rejects redirects (redirect: error) on credentialed requests and non-image payloads', async () => {
    const inits = [];
    const fetchImpl = async (url, init) => {
        inits.push(init);
        if (url.endsWith('/sd-models')) return jsonResponse([]);
        if (url.endsWith('/samplers')) return jsonResponse([]);
        return jsonResponse({ images: [PNG_B64] });
    };
    const config = { baseUrl: 'http://localhost:7860', authType: 'basic' };
    await sdWebui.generate({ prompt: 'a' }, { config, key: 'u:p', fetchImpl });
    await sdWebui.listModels({ config, key: 'u:p', fetchImpl });
    await sdWebui.listSamplers({ config, key: 'u:p', fetchImpl });
    await sdWebui.probe({ config, key: 'u:p', fetchImpl });
    assert.equal(inits.length, 4);
    for (const init of inits) assert.equal(init.redirect, 'error');

    // Non-image base64 (plain text), empty data URI rejected
    for (const bad of ['', Buffer.from('{"error":"not an image"}').toString('base64'), 'data:image/png;base64,' + Buffer.from('GIF89a-fake').toString('base64')]) {
        await assert.rejects(
            sdWebui.generate({ prompt: 'a' }, { config: { baseUrl: 'http://localhost:7860' }, fetchImpl: async () => jsonResponse({ images: [bad] }) }),
            /图像/
        );
    }
    // JPEG and WebP magic accepted
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.from('xxxx')]);
    assert.equal(sdWebui.base64ToBlob(jpeg.toString('base64')).mimeType, 'image/jpeg');
    assert.equal(sdWebui.base64ToBlob(webp.toString('base64')).mimeType, 'image/webp');
});

test('SD WebUI redacts bare base64 basic credentials and remote filenames in error details', async () => {
    const userPass = 'admin:supersecretpass';
    const bareB64 = Buffer.from(userPass, 'utf8').toString('base64');
    const bareB64NoPad = bareB64.replace(/=+$/, '');
    const detail = `Model NotFoundError: checkpoint /models/private/MySpecialModel_v3.safetensors failed with cred ${bareB64} or ${bareB64NoPad} user=${userPass}`;
    const badFetch = async () => jsonResponse({ detail }, 400);
    await assert.rejects(
        sdWebui.generate({ prompt: 'a' }, { config: { baseUrl: 'http://localhost:7860', authType: 'basic' }, key: userPass, fetchImpl: badFetch }),
        (err) => {
            assert.ok(!err.message.includes(bareB64), 'bare base64 leaked: ' + err.message);
            assert.ok(!err.message.includes(bareB64NoPad), 'unpadded base64 leaked: ' + err.message);
            assert.ok(!err.message.includes(userPass));
            assert.ok(!err.message.includes('MySpecialModel'), 'remote filename leaked: ' + err.message);
            assert.ok(!err.message.includes('supersecretpass'));
            return true;
        }
    );
});

test('regression on earlier SD WebUI credential redaction test (no literal X-API-Key query leak)', async () => {
    const badFetch = async () => jsonResponse({ detail: 'Auth failed: ' + 'X-' + 'API-Key' + '=' + 'abc' + '12345' + ' Authorization: Basic YWRtaW46czNjcjN0cGFzcw==' }, 401);
    await assert.rejects(
        sdWebui.generate({ prompt: 'a' }, { config: { baseUrl: 'http://localhost:7860', authType: 'api-key' }, key: 'abc12345', fetchImpl: badFetch }),
        err => !err.message.includes('abc12345') && !err.message.includes('YWRtaW46')
    );
});

test('settings page wires provider/driver/auth options from registry and loads drivers in order', () => {
    const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const appJs = readFileSync(new URL('../assets/js/app.js', import.meta.url), 'utf8');

    const idx = name => indexHtml.indexOf(`'${name}'`);
    const order = ['image-providers', 'image-drivers/sta1n-nai', 'image-drivers/novelai', 'image-drivers/sd-webui', 'image-generation', 'app'];
    for (const name of order) assert.ok(idx(name) !== -1, `missing script ${name} in index.html`);
    for (let i = 1; i < order.length; i++) assert.ok(idx(order[i]) > idx(order[i - 1]), `script load order wrong at ${order[i]}`);

    // Settings dropdowns bound to registry-driven computed/options in app.js
    assert.match(appJs, /imageProviderSelectOptions\s*=\s*computed\([\s\S]*?RPHubImageProviders\.PRESETS/);
    assert.match(appJs, /imageDriverOptions\s*=\s*Object\.entries\(RPHubImageProviders\.DRIVER_LABELS/);
    assert.match(appJs, /RPHubImageProviders\.AUTH_TYPE_OPTIONS/);
    assert.ok(indexHtml.includes(':options="imageProviderSelectOptions"'));
    assert.ok(indexHtml.includes(':options="imageDriverOptions"'));
    assert.ok(indexHtml.includes(':options="imageAuthTypeOptions"'));

    // sd-webui & comfyui baseUrl input present and wired to credential origin revocation
    assert.ok(indexHtml.includes("image-drivers/comfyui"));
    assert.ok(indexHtml.includes("settings.imageProviderId === 'sd-webui' || settings.imageProviderId === 'comfyui'"));
    const sdBlockStart = indexHtml.indexOf("v-if=\"settings.imageProviderId === 'sd-webui' || settings.imageProviderId === 'comfyui'\"");
    const sdBlock = indexHtml.slice(sdBlockStart, sdBlockStart + 900);
    assert.ok(sdBlock.includes('v-model="activeImageProviderConfig.baseUrl"'));
    assert.ok(sdBlock.includes('@change="onCustomBaseUrlChange"'));
    assert.match(appJs, /isImageKeyOriginBoundProvider[\s\S]*?'sd-webui'/);
    assert.ok(indexHtml.includes('basic') || (providers.AUTH_TYPE_OPTIONS.some(o => o.value === 'basic')));
});
