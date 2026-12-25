/*
 * NovelAI 官方直连生图驱动（POST https://image.novelai.net/ai/generate-image）
 * 不经过第三方中转；响应为 ZIP 压缩包，内建纯 JS ZIP 读取器（STORE / DEFLATE）。
 * 挂载到 window.RPHubImageDrivers['novelai']，并兼容 CommonJS。
 */
(function (root) {
    'use strict';

    const DEFAULT_BASE_URL = 'https://image.novelai.net';
    const GENERATE_PATH = '/ai/generate-image';
    const SIZE_MAP = {
        '竖图': { width: 832, height: 1216 },
        '横图': { width: 1216, height: 832 },
        '方图': { width: 1024, height: 1024 }
    };
    const BUILTIN_MODELS = Object.freeze([
        'nai-diffusion-4-5-full',
        'nai-diffusion-4-5-curated',
        'nai-diffusion-4-curated-preview',
        'nai-diffusion-4-full',
        'nai-diffusion-3',
        'nai-diffusion-furry-3'
    ]);

    // ZIP / response resource bounds (guard against zip bombs and oversized payloads).
    const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
    const MAX_ZIP_ENTRIES = 32;
    const MAX_ZIP_ENTRY_BYTES = 16 * 1024 * 1024;
    const MAX_ZIP_TOTAL_BYTES = 32 * 1024 * 1024;

    const capabilities = Object.freeze({
        asyncJobs: false,
        balance: false,
        styles: true,
        negativePrompt: true,
        modelsFetch: false
    });

    function isPlainObject(value) {
        return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
    }

    function getParams(config) {
        return isPlainObject(config?.params) ? config.params : {};
    }

    function stripTrailingSlashes(value) {
        return String(value ?? '').trim().replace(/\/+$/, '');
    }

    function getProvidersApi() {
        return root?.RPHubImageProviders || globalThis.RPHubImageProviders || null;
    }

    function getValidatedEndpointLocal(baseUrl, override, defaultPath) {
        const api = getProvidersApi();
        if (api?.resolveValidatedEndpoint) return api.resolveValidatedEndpoint(baseUrl, override, defaultPath);
        const cleanOverride = String(override ?? '').trim();
        if (!cleanOverride) return `${baseUrl}${defaultPath}`;
        let resolved;
        try {
            resolved = new URL(cleanOverride, `${baseUrl}/`);
        } catch (_) {
            throw new Error('无效的 endpointOverride');
        }
        if (resolved.origin !== new URL(baseUrl).origin) {
            throw new Error('endpointOverride 与 Base URL 不同源，已拒绝跨源请求以保护 API Key');
        }
        return resolved.href;
    }

    function redactUrlCredentials(text) {
        let out = String(text);
        out = out.replace(/(https?:\/\/)([^/\s@]*:[^/\s@]+)@/gi, '$1***@');
        out = out.replace(/([?&](?:token|api[_-]?key|key|auth|authorization|access[_-]?token|secret|password)=)[^&#\s"'<>]*/gi, '$1***');
        return out;
    }

    function sanitizeText(input, secrets = []) {
        let text = input === null || input === undefined ? '' : String(input);
        const allSecrets = [];
        for (const secret of secrets) {
            const s = String(secret ?? '').trim();
            if (!s) continue;
            allSecrets.push(s);
            if (s.includes(':')) {
                for (const part of s.split(':')) {
                    if (part.trim().length >= 4) allSecrets.push(part.trim());
                }
            }
        }
        allSecrets.sort((a, b) => b.length - a.length);
        for (const secret of new Set(allSecrets)) {
            text = text.split(secret).join('[REDACTED]');
            try {
                const encoded = encodeURIComponent(secret);
                if (encoded !== secret) text = text.split(encoded).join('[REDACTED]');
            } catch (_) { /* ignore */ }
        }
        text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]');
        text = text.replace(/\b(nai|sk|pk|rk|key)-[A-Za-z0-9_-]{8,}\b/g, '$1-[REDACTED]');
        text = redactUrlCredentials(text);
        return text;
    }

    // Resolve Base URL: never fall back to official domain for custom-* or explicitly empty Base URL.
    function resolveBaseUrlInput(source = {}) {
        const config = isPlainObject(source.config) ? source.config : source;
        const providerId = String(source.providerId || config.providerId || config.id || '');
        const isCustom = providerId === 'custom' || providerId.startsWith('custom-') || config.isCustom === true;
        const explicit = source.baseUrl !== undefined ? source.baseUrl
            : config.baseUrl !== undefined ? config.baseUrl
                : source.apiUrl !== undefined ? source.apiUrl
                    : config.apiUrl !== undefined ? config.apiUrl : undefined;
        if (explicit !== undefined) {
            const trimmed = String(explicit ?? '').trim();
            if (!trimmed) throw new Error('未配置有效 Base URL');
            return normalizeBaseUrl(trimmed);
        }
        if (isCustom) throw new Error('未配置有效 Base URL');
        return DEFAULT_BASE_URL;
    }

    function normalizeBaseUrl(rawBaseUrl) {
        const stripped = stripTrailingSlashes(rawBaseUrl);
        let parsed;
        try {
            parsed = new URL(stripped);
        } catch (_) {
            throw new Error('未配置有效 Base URL');
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('Base URL 仅支持 http/https 协议');
        }
        if (parsed.username || parsed.password) {
            throw new Error('Base URL 不能包含用户名或密码等用户信息');
        }
        if (parsed.search || parsed.hash) {
            throw new Error('Base URL 不能包含查询串或片段 (#)');
        }
        let out = stripTrailingSlashes(parsed.href);
        out = out.replace(/\/ai\/generate-image$/i, '');
        return out;
    }

    function getEndpointOverrideInput(config = {}, explicitOverride) {
        const params = getParams(config);
        const innerParams = getParams(config.config);
        return explicitOverride
            ?? (config.endpointOverride !== undefined ? config.endpointOverride : undefined)
            ?? params.endpointOverride
            ?? innerParams.endpointOverride;
    }

    function resolveEndpoint(config = {}, endpointOverrideInput) {
        const baseUrl = resolveBaseUrlInput(config);
        const override = getEndpointOverrideInput(config, endpointOverrideInput);
        const endpoint = getValidatedEndpointLocal(baseUrl, override, GENERATE_PATH);
        return { baseUrl, endpoint };
    }

    // Merge nested context.config with outer context fields without losing outer providerId/baseUrl/auth.
    function resolveContext(context = {}, request = {}) {
        const outer = isPlainObject(context) ? context : {};
        const inner = isPlainObject(outer.config) ? outer.config : {};
        const reqCfg = isPlainObject(request.config) ? request.config : {};
        const config = { ...inner };
        for (const [k, v] of Object.entries(outer)) {
            if (['config', 'fetchImpl', 'fetch', 'signal'].includes(k)) continue;
            if (v !== undefined) config[k] = v;
        }
        for (const [k, v] of Object.entries(reqCfg)) {
            if (v !== undefined) config[k] = v;
        }
        config.params = { ...getParams(inner), ...getParams(outer), ...(isPlainObject(request.params) ? request.params : {}) };
        const providerId = String(
            request.providerId || outer.providerId || inner.providerId || reqCfg.providerId || config.providerId || ''
        );
        if (providerId) config.providerId = providerId;
        if (request.baseUrl !== undefined) config.baseUrl = request.baseUrl;
        if (request.endpointOverride !== undefined) config.endpointOverride = request.endpointOverride;

        const key = String(
            request?.key ?? request?.apiKey ?? outer.key ?? outer.apiKey ?? outer.token
            ?? inner.key ?? inner.apiKey ?? inner.token ?? config.key ?? config.apiKey ?? config.token ?? ''
        ).trim();
        const fetchImpl = outer.fetchImpl || outer.fetch || inner.fetchImpl
            || (typeof root !== 'undefined' && root.fetch ? root.fetch.bind(root) : globalThis.fetch?.bind(globalThis));
        return { config, key, fetchImpl, signal: request.signal || outer.signal };
    }

    function getNegativePrompt(request = {}, context = {}, params = {}) {
        const config = context.config || context;
        const candidates = [
            request.negativePrompt,
            request.negative,
            request.negative_prompt,
            params.negativePrompt,
            params.negative_prompt,
            context.negativePrompt,
            config.negativePrompt,
            config.negative
        ];
        const found = candidates.find(v => typeof v === 'string' && v.trim() !== '');
        return found !== undefined ? String(found) : '';
    }

    function buildPrompt(request = {}, context = {}, params = {}) {
        const config = context.config || context;
        const rawPrompt = String(request.prompt ?? request.tag ?? '').trim();
        const artistsRaw = request.customArtists ?? request.artists
            ?? (typeof request.customImageArtists === 'string' ? request.customImageArtists : undefined)
            ?? params.customArtists ?? context.customArtists
            ?? config.customArtists ?? config.customImageArtists ?? '';
        const customArtists = Array.isArray(artistsRaw) ? artistsRaw.join(', ') : String(artistsRaw || '').trim();
        const styleKey = String(request.style ?? params.style ?? context.style ?? config.style ?? '').trim();
        const model = String(request.model || params.model || config.model || context.model || BUILTIN_MODELS[0] || '');
        const providersApi = (typeof root !== 'undefined' && root.RPHubImageProviders) || globalThis.RPHubImageProviders;
        let artists = customArtists;
        if (styleKey && styleKey !== 'custom' && providersApi?.resolveNaiStyleArtists) {
            const presetArtists = providersApi.resolveNaiStyleArtists(styleKey, customArtists, model);
            artists = presetArtists || customArtists;
        } else if (styleKey === 'custom') {
            artists = customArtists;
        }
        if (artists.trim()) return rawPrompt ? `${artists.trim()}, ${rawPrompt}` : artists.trim();
        return rawPrompt;
    }

    function resolveDimensions(request = {}, context = {}, params = {}) {
        const config = context.config || context;
        const size = request.size ?? params.size ?? context.size ?? config.size ?? config.defaultSize ?? '竖图';
        const sizeText = String(size || '竖图').trim();
        let dims = SIZE_MAP[sizeText];
        if (!dims) {
            const match = sizeText.match(/^(\d+)\s*[x×*]\s*(\d+)$/i);
            if (match) dims = { width: Number(match[1]), height: Number(match[2]) };
        }
        if (!dims) {
            if (sizeText.includes('横')) dims = SIZE_MAP['横图'];
            else if (sizeText.includes('方')) dims = SIZE_MAP['方图'];
            else dims = SIZE_MAP['竖图'];
        }
        const width = Number(request.width ?? params.width ?? dims.width) || dims.width;
        const height = Number(request.height ?? params.height ?? dims.height) || dims.height;
        return { width: Math.round(width), height: Math.round(height), sizeLabel: sizeText };
    }

    function isV4PlusModel(model) {
        return /^nai-diffusion-4/i.test(String(model || ''));
    }

    function buildPayload(request = {}, context = {}) {
        const config = context.config || context;
        const params = { ...getParams(config), ...(isPlainObject(request.params) ? request.params : {}) };
        const model = String(request.model || config.model || params.model || 'nai-diffusion-4-5-full').trim();
        const prompt = buildPrompt(request, context, params);
        const negative = getNegativePrompt(request, context, params);
        const { width, height } = resolveDimensions(request, context, params);
        const steps = Number(request.steps ?? params.steps ?? 28) || 28;
        const scale = Number(request.scale ?? request.cfg_scale ?? params.scale ?? 5);
        const sampler = request.sampler || request.sampler_name || params.sampler || 'k_euler_ancestral';
        const noiseSchedule = request.noise_schedule || params.noise_schedule || 'karras';
        const seedInput = request.seed ?? params.seed;
        const seed = seedInput !== undefined && seedInput !== null && Number.isFinite(Number(seedInput))
            ? Number(seedInput)
            : Math.floor(Math.random() * 4294967295);

        const parameters = {
            width,
            height,
            scale: Number.isFinite(scale) ? scale : 5,
            sampler,
            steps,
            seed,
            n_samples: 1,
            noise_schedule: noiseSchedule,
            negative_prompt: negative
        };

        if (isV4PlusModel(model)) {
            parameters.v4_prompt = {
                caption: { base_caption: prompt, char_captions: [] },
                use_coords: false,
                use_order: true
            };
            parameters.v4_negative_prompt = {
                caption: { base_caption: negative, char_captions: [] },
                use_coords: false,
                use_order: true
            };
        }

        return {
            input: prompt,
            model,
            action: 'generate',
            parameters
        };
    }

    // ---------- Pure JS ZIP reader (STORE=0, DEFLATE=8) with strict resource limits ----------

    function validateZipEntryName(rawName) {
        const name = String(rawName || '');
        if (!name || name.includes('\0') || /[\u0000-\u001f]/.test(name) || name.includes('\\')) {
            throw new Error('ZIP 包含非法条目路径');
        }
        if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
            throw new Error(`ZIP 条目路径不允许绝对路径: ${name}`);
        }
        const isDir = name.endsWith('/');
        const parts = name.split('/');
        const bodyParts = isDir ? parts.slice(0, -1) : parts;
        if (bodyParts.some(p => p === '' || p === '.' || p === '..')) {
            throw new Error(`ZIP 条目存在路径穿越或非法片段: ${name}`);
        }
        return { name, isDir, aliasKey: name.toLowerCase() };
    }

    async function inflateRawBounded(compressed, maxOutputBytes) {
        const limit = Math.max(0, Number(maxOutputBytes) || 0);
        if (typeof DecompressionStream === 'function') {
            const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
            const reader = stream.getReader();
            const chunks = [];
            let total = 0;
            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
                    total += chunk.byteLength;
                    if (total > limit) {
                        try { await reader.cancel(); } catch (_) { /* ignore */ }
                        throw new Error('ZIP 解压数据超过单条目/总大小上限');
                    }
                    chunks.push(chunk);
                }
            } finally {
                reader.releaseLock?.();
            }
            const out = new Uint8Array(total);
            let pos = 0;
            for (const chunk of chunks) {
                out.set(chunk, pos);
                pos += chunk.byteLength;
            }
            return out;
        }
        // Node fallback when DecompressionStream is unavailable (maxOutputLength stops zip bombs).
        try {
            const zlib = await import('node:zlib');
            const out = zlib.inflateRawSync(Buffer.from(compressed), { maxOutputLength: limit });
            return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
        } catch (err) {
            if (err?.code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|too large/i.test(String(err?.message || ''))) {
                throw new Error('ZIP 解压数据超过单条目/总大小上限');
            }
            throw new Error('当前环境不支持或无法解压 DEFLATE 数据');
        }
    }

    async function unzipBuiltIn(input) {
        const bytes = input instanceof Uint8Array
            ? input
            : new Uint8Array(input.buffer || input, input.byteOffset || 0, input.byteLength);
        if (bytes.byteLength > MAX_RESPONSE_BYTES) throw new Error('ZIP 压缩包体积超过上限');
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (bytes.byteLength < 22) throw new Error('ZIP 数据长度不足');

        // Locate End of Central Directory record (scan backwards, comment max 65535 bytes)
        let eocdOffset = -1;
        const minPos = Math.max(0, bytes.byteLength - 22 - 65535);
        for (let i = bytes.byteLength - 22; i >= minPos; i--) {
            if (view.getUint32(i, true) === 0x06054b50) {
                eocdOffset = i;
                break;
            }
        }
        if (eocdOffset < 0) throw new Error('无效的 ZIP 文件（未找到目录结尾记录）');

        const entryCount = view.getUint16(eocdOffset + 10, true);
        if (entryCount > MAX_ZIP_ENTRIES) throw new Error(`ZIP 条目数超过上限 (${MAX_ZIP_ENTRIES})`);
        let offset = view.getUint32(eocdOffset + 16, true);
        const decoder = new TextDecoder('utf-8');
        const entries = {};
        const seenAliases = new Set();
        let totalUncompressed = 0;

        for (let i = 0; i < entryCount; i++) {
            if (offset + 46 > bytes.byteLength || view.getUint32(offset, true) !== 0x02014b50) {
                throw new Error('ZIP 中央目录损坏');
            }
            const flags = view.getUint16(offset + 8, true);
            const method = view.getUint16(offset + 10, true);
            const compressedSize = view.getUint32(offset + 20, true);
            const uncompressedSize = view.getUint32(offset + 24, true);
            const nameLen = view.getUint16(offset + 28, true);
            const extraLen = view.getUint16(offset + 30, true);
            const commentLen = view.getUint16(offset + 32, true);
            const localHeaderOffset = view.getUint32(offset + 42, true);
            if (offset + 46 + nameLen > bytes.byteLength) throw new Error('ZIP 中央目录越界');
            const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
            offset += 46 + nameLen + extraLen + commentLen;

            const checked = validateZipEntryName(name);
            if (checked.isDir) continue;
            if (seenAliases.has(checked.aliasKey)) throw new Error(`ZIP 包含重复或别名冲突条目: ${name}`);
            seenAliases.add(checked.aliasKey);

            if (uncompressedSize > MAX_ZIP_ENTRY_BYTES) throw new Error(`ZIP 单条目解压体积超过上限: ${name}`);
            if (totalUncompressed + uncompressedSize > MAX_ZIP_TOTAL_BYTES) {
                throw new Error('ZIP 总解压体积超过上限');
            }

            if (localHeaderOffset + 30 > bytes.byteLength || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
                throw new Error(`ZIP 本地文件头损坏: ${name}`);
            }
            if ((flags & 0x0001) !== 0) throw new Error(`ZIP 不支持加密条目: ${name}`);
            const localNameLen = view.getUint16(localHeaderOffset + 26, true);
            const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
            const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
            if (dataStart + compressedSize > bytes.byteLength) throw new Error(`ZIP 条目越界: ${name}`);
            const compressed = bytes.subarray(dataStart, dataStart + compressedSize);

            let data;
            if (method === 0) {
                if (compressedSize !== uncompressedSize || compressedSize > MAX_ZIP_ENTRY_BYTES) {
                    throw new Error(`ZIP 条目大小不合法: ${name}`);
                }
                data = new Uint8Array(compressed);
            } else if (method === 8) {
                data = await inflateRawBounded(compressed, Math.min(MAX_ZIP_ENTRY_BYTES, MAX_ZIP_TOTAL_BYTES - totalUncompressed));
            } else {
                throw new Error(`ZIP 不支持的压缩方式 ${method} (${name})`);
            }
            if (uncompressedSize > 0 && data.byteLength !== uncompressedSize) {
                throw new Error(`ZIP 条目解压后大小不匹配: ${name}`);
            }
            totalUncompressed += data.byteLength;
            if (totalUncompressed > MAX_ZIP_TOTAL_BYTES) throw new Error('ZIP 总解压体积超过上限');
            entries[name] = data;
        }
        return entries;
    }

    function toUint8(value) {
        if (value instanceof Uint8Array) return value;
        if (value instanceof ArrayBuffer) return new Uint8Array(value);
        if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        if (value && typeof value === 'object') {
            const inner = value.data ?? value.bytes ?? value.content ?? value.buffer;
            if (inner !== undefined && inner !== value) return toUint8(inner);
            if (typeof value.getData === 'function') {
                try { return toUint8(value.getData()); } catch (_) { /* ignore */ }
            }
        }
        return null;
    }

    function normalizeZipEntries(result) {
        const entries = [];
        const push = (name, value) => {
            const data = toUint8(value);
            if (name && data) entries.push({ name: String(name), data });
        };
        if (result instanceof Map) {
            for (const [name, value] of result.entries()) push(name, value);
        } else if (Array.isArray(result)) {
            for (const item of result) push(item?.name || item?.filename || item?.path, item);
        } else if (result && typeof result === 'object') {
            if (result.entries && (Array.isArray(result.entries) || result.entries instanceof Map)) {
                return normalizeZipEntries(result.entries);
            }
            for (const [name, value] of Object.entries(result)) {
                if (['entries', 'files', 'centralDirectory'].includes(name)) continue;
                push(name, value);
            }
            if (!entries.length && result.files && typeof result.files === 'object') {
                for (const [name, value] of Object.entries(result.files)) push(name, value);
            }
        }
        return entries;
    }

    function validateExternalEntries(entries) {
        if (!Array.isArray(entries)) throw new Error('ZIP 解析结果格式无效');
        if (entries.length > MAX_ZIP_ENTRIES) throw new Error(`ZIP 条目数超过上限 (${MAX_ZIP_ENTRIES})`);
        const seenAliases = new Set();
        let total = 0;
        for (const entry of entries) {
            const checked = validateZipEntryName(entry.name);
            if (checked.aliasKey && !checked.isDir) {
                if (seenAliases.has(checked.aliasKey)) throw new Error(`ZIP 包含重复或别名冲突条目: ${entry.name}`);
                seenAliases.add(checked.aliasKey);
            }
            const size = entry.data?.byteLength || 0;
            if (size > MAX_ZIP_ENTRY_BYTES) throw new Error(`ZIP 单条目解压体积超过上限: ${entry.name}`);
            total += size;
            if (total > MAX_ZIP_TOTAL_BYTES) throw new Error('ZIP 总解压体积超过上限');
        }
        return entries;
    }

    async function unzipArchive(arrayBuffer, token = '') {
        const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
        if (bytes.byteLength > MAX_RESPONSE_BYTES) {
            throw new Error(sanitizeText('NovelAI 响应体积超过上限', [token]));
        }
        const inputBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        const external = root?.RPHubImageZip || globalThis.RPHubImageZip;
        if (external) {
            try {
                // Phase 3 real ZIP interface: readZip / parseZip, with legacy unzip fallback.
                const method = ['readZip', 'parseZip', 'unzip'].find(name => typeof external[name] === 'function');
                if (method) {
                    const rawResult = await external[method](inputBuffer, {
                        maxEntries: MAX_ZIP_ENTRIES,
                        maxFileSize: MAX_ZIP_ENTRY_BYTES,
                        maxTotalSize: MAX_ZIP_TOTAL_BYTES
                    });
                    const entries = validateExternalEntries(normalizeZipEntries(rawResult));
                    return entries;
                }
            } catch (err) {
                throw new Error(sanitizeText(`ZIP 解析失败: ${err?.message || err}`, [token]));
            }
        }
        return normalizeZipEntries(await unzipBuiltIn(bytes));
    }

    function sniffImageMime(bytes) {
        if (bytes && bytes.length >= 8) {
            if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
                && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
                return 'image/png';
            }
        }
        if (bytes && bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
        if (bytes && bytes.length >= 12
            && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
            && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
            return 'image/webp';
        }
        return '';
    }

    async function parseZipImage(buffer, dimensions, token = '') {
        const bytes = buffer instanceof Uint8Array
            ? buffer
            : new Uint8Array(buffer.buffer || buffer, buffer.byteOffset || 0, buffer.byteLength);
        if (bytes.byteLength === 0) throw new Error('NovelAI 返回了空响应');
        if (bytes.byteLength > MAX_RESPONSE_BYTES) throw new Error('NovelAI 响应体积超过上限');
        const directMime = sniffImageMime(bytes);
        if (directMime) {
            const blob = new Blob([bytes], { type: directMime });
            return { status: 'done', blob, mimeType: directMime, width: dimensions.width, height: dimensions.height };
        }
        let entries;
        try {
            entries = await unzipArchive(bytes, token);
        } catch (err) {
            throw new Error(sanitizeText(`NovelAI 图像包解压失败: ${err?.message || err}`, [token]));
        }
        const candidates = entries.filter(e => !e.name.startsWith('__MACOSX/') && e.name.toLowerCase() !== 'metadata');
        const imageEntry = candidates.find(e => sniffImageMime(e.data))
            || candidates.find(e => /\.(png|jpe?g|webp)$/i.test(e.name));
        if (!imageEntry) throw new Error('NovelAI 返回的 ZIP 压缩包中未找到图像文件');
        const mimeType = sniffImageMime(imageEntry.data);
        if (!mimeType) throw new Error('NovelAI 返回的图像文件不是有效的 PNG/JPEG/WebP 图像');
        const blob = new Blob([imageEntry.data], { type: mimeType });
        return {
            status: 'done',
            blob,
            mimeType,
            width: dimensions.width,
            height: dimensions.height
        };
    }

    function makeHttpError(status, detail, fallbackLabel, secrets) {
        const cleanDetail = sanitizeText(detail || '', secrets).slice(0, 500);
        const prefix = status === 401 || status === 403
            ? `鉴权失败 (${status})`
            : status === 429
                ? `请求过于频繁或额度不足 (${status})`
                : `${fallbackLabel}失败 (HTTP ${status})`;
        const message = cleanDetail ? `${prefix}: ${cleanDetail}` : prefix;
        const error = new Error(message);
        error.status = status;
        error.code = status === 401 || status === 403 ? 'auth_error' : status === 429 ? 'rate_limit' : 'http_error';
        return error;
    }

    async function readErrorDetail(response) {
        let raw = '';
        try {
            if (typeof response.text === 'function') raw = await response.text();
            else if (typeof response.json === 'function') raw = JSON.stringify(await response.json());
        } catch (_) { /* ignore */ }
        try {
            const json = JSON.parse(raw);
            return json?.message || json?.error?.message || (typeof json?.error === 'string' ? json.error : '')
                || json?.detail || raw;
        } catch (_) {
            return raw;
        }
    }

    async function readResponseBytesBounded(response, signal) {
        const reader = response?.body?.getReader?.();
        if (reader) {
            const chunks = [];
            let total = 0;
            const onAbort = () => { try { reader.cancel(); } catch (_) { /* ignore */ } };
            signal?.addEventListener?.('abort', onAbort, { once: true });
            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
                    total += chunk.byteLength;
                    if (total > MAX_RESPONSE_BYTES) {
                        try { await reader.cancel(); } catch (_) { /* ignore */ }
                        throw new Error(`NovelAI 响应体积超过上限 (${MAX_RESPONSE_BYTES} 字节)`);
                    }
                    chunks.push(chunk);
                }
            } finally {
                signal?.removeEventListener?.('abort', onAbort);
                reader.releaseLock?.();
            }
            const merged = new Uint8Array(total);
            let pos = 0;
            for (const chunk of chunks) {
                merged.set(chunk, pos);
                pos += chunk.byteLength;
            }
            return merged.buffer;
        }
        const buffer = await response.arrayBuffer();
        if (buffer.byteLength > MAX_RESPONSE_BYTES) {
            throw new Error(`NovelAI 响应体积超过上限 (${MAX_RESPONSE_BYTES} 字节)`);
        }
        return buffer;
    }

    function validate(config = {}, key) {
        const errors = [];
        const actualKey = String(key ?? config.key ?? config.apiKey ?? '').trim();
        const authType = String(config.authType || 'bearer').toLowerCase();
        if (authType !== 'bearer') errors.push('NovelAI 驱动仅支持 bearer 鉴权方式');
        if (!actualKey) errors.push('NovelAI API Token 不能为空');
        try {
            resolveEndpoint(resolveContext({ config }).config);
        } catch (err) {
            if (!errors.includes(err.message)) errors.push(err.message);
        }
        return { valid: errors.length === 0, ok: errors.length === 0, errors, error: errors[0] || null };
    }

    // Non-billing, CORS-simple probe: GET without Authorization avoids preflight failures
    // and never submits an image generation job. Distinguishes reachability from auth verification.
    async function probe(context = {}, request = {}) {
        const ctx = resolveContext(context, request);
        const startedAt = Date.now();
        try {
            const { baseUrl } = resolveEndpoint(ctx.config);
            if (typeof ctx.fetchImpl !== 'function') throw new Error('当前环境不支持 fetch');
            const response = await ctx.fetchImpl(baseUrl, {
                method: 'GET',
                headers: { Accept: 'application/json' },
                signal: ctx.signal
            });
            const status = Number(response?.status || 0);
            // Any HTTP response (200, 401, 403, 404, 405...) proves the host is reachable.
            // Because no credential was sent (to avoid CORS preflight), token validity is unverified.
            const reachable = response != null && status >= 200 && status < 600;
            const message = reachable
                ? `服务可达 (HTTP ${status})，未验证 Token 鉴权（生成时会验证密钥）`
                : '服务响应异常';
            return {
                ok: reachable,
                reachable,
                authVerified: false,
                authFailed: false,
                status,
                latencyMs: Math.max(0, Date.now() - startedAt),
                message,
                ...(reachable ? {} : { error: message })
            };
        } catch (err) {
            const message = sanitizeText(err?.message || String(err), [ctx.key]);
            return {
                ok: false,
                reachable: false,
                authVerified: false,
                authFailed: false,
                status: 0,
                latencyMs: Math.max(0, Date.now() - startedAt),
                message,
                error: message
            };
        }
    }

    function listModels() {
        return { supported: true, builtin: true, models: BUILTIN_MODELS.slice() };
    }

    async function generate(request = {}, context = {}) {
        // Unified context: preserve outer providerId/baseUrl/key even when config is nested.
        const ctx = resolveContext(context, request);
        const config = ctx.config;
        const authType = String(config.authType || 'bearer').toLowerCase();
        if (authType !== 'bearer') {
            throw new Error('NovelAI 驱动仅支持 bearer 鉴权方式');
        }
        if (!ctx.key) {
            throw new Error('NovelAI API Token 不能为空');
        }
        const { endpoint } = resolveEndpoint(config);
        if (typeof ctx.fetchImpl !== 'function') throw new Error('当前环境不支持 fetch');

        const payload = buildPayload(request, ctx);
        let response;
        try {
            response = await ctx.fetchImpl(endpoint, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/zip, application/octet-stream, image/*, application/json',
                    Authorization: `Bearer ${ctx.key}`
                },
                body: JSON.stringify(payload),
                signal: request.signal || ctx.signal,
                redirect: 'error'
            });
        } catch (err) {
            const error = new Error(sanitizeText(`网络请求异常: ${err?.message || err}`, [ctx.key]));
            error.code = 'network_error';
            throw error;
        }

        const status = Number(response?.status || 0);
        if (!response || response.ok === false || status >= 400) {
            const detail = await readErrorDetail(response || {});
            throw makeHttpError(status, detail, '图像生成', [ctx.key]);
        }

        let buffer;
        try {
            buffer = await readResponseBytesBounded(response, request.signal || ctx.signal);
        } catch (err) {
            throw new Error(sanitizeText(`读取 NovelAI 响应失败: ${err?.message || err}`, [ctx.key]));
        }
        return parseZipImage(buffer, { width: payload.parameters.width, height: payload.parameters.height }, ctx.key);
    }

    const driver = {
        id: 'novelai',
        DEFAULT_BASE_URL,
        GENERATE_PATH,
        BUILTIN_MODELS,
        SIZE_MAP,
        MAX_RESPONSE_BYTES,
        MAX_ZIP_ENTRIES,
        MAX_ZIP_ENTRY_BYTES,
        MAX_ZIP_TOTAL_BYTES,
        capabilities,
        validate,
        probe,
        listModels,
        generate,
        buildPayload,
        resolveEndpoint,
        sniffImageMime,
        unzip: unzipArchive
    };

    if (root) {
        root.RPHubImageDrivers = root.RPHubImageDrivers || {};
        root.RPHubImageDrivers['novelai'] = driver;
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = driver;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
