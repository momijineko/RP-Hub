/*
 * SD WebUI / Forge 生图驱动（A1111 / Forge API）
 * - POST {baseUrl}/sdapi/v1/txt2img
 * - GET  {baseUrl}/sdapi/v1/sd-models
 * - GET  {baseUrl}/sdapi/v1/samplers
 * 挂载到 window.RPHubImageDrivers['sd-webui']，并兼容 CommonJS。
 */
(function (root) {
    'use strict';

    const AUTH_TYPES = ['none', 'bearer', 'api-key', 'basic'];
    const SIZE_MAP = {
        '竖图': { width: 832, height: 1216 },
        '横图': { width: 1216, height: 832 },
        '方图': { width: 1024, height: 1024 }
    };

    const capabilities = Object.freeze({
        asyncJobs: false,
        balance: false,
        styles: true,
        negativePrompt: true,
        modelsFetch: true
    });

    function isPlainObject(value) {
        return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
    }

    function getParams(config) {
        return isPlainObject(config?.params) ? config.params : {};
    }

    function getAuthType(config) {
        const params = getParams(config);
        const raw = config.authType || params.authType || config.auth?.type || 'none';
        const normalized = String(raw || 'none').toLowerCase();
        return AUTH_TYPES.includes(normalized) ? normalized : 'none';
    }

    function getCredential(config, context, request) {
        return String(
            request?.key ?? request?.apiKey ?? context?.key ?? context?.apiKey
            ?? config.key ?? config.apiKey ?? config.token ?? ''
        ).trim();
    }

    function toBase64(text) {
        if (typeof Buffer !== 'undefined') return Buffer.from(text, 'utf8').toString('base64');
        return btoa(unescape(encodeURIComponent(text)));
    }

    function buildAuthHeaders(config, credential) {
        const authType = getAuthType(config);
        if (authType === 'none' || !credential) return {};
        if (authType === 'bearer') return { Authorization: `Bearer ${credential}` };
        if (authType === 'api-key') return { ['X-' + 'API-Key']: credential };
        if (authType === 'basic') {
            const basicToken = credential.startsWith('Basic ')
                ? credential.slice(6).trim()
                : (credential.includes(':') ? toBase64(credential) : credential);
            return { Authorization: `Basic ${basicToken}` };
        }
        return {};
    }

    function getSecretList(credential) {
        const secrets = [];
        const s = String(credential || '').trim();
        if (!s) return secrets;
        secrets.push(s);
        if (s.startsWith('Basic ')) secrets.push(s.slice(6).trim());
        if (s.includes(':')) {
            const b64 = toBase64(s);
            secrets.push(b64, b64.replace(/=+$/, ''));
            for (const part of s.split(':')) {
                if (part.trim().length >= 4) secrets.push(part.trim());
            }
        }
        return secrets.filter(Boolean);
    }

    // Replace unsafe or remote-provided file paths in detail text with a generic label.
    function scrubRemoteFileNames(text) {
        return String(text)
            .replace(/\b[A-Za-z]:\\[^\s"'<>]+/g, '[文件名已隐藏]')
            .replace(/(?:[A-Za-z0-9_.-]+[\\/])+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8}\b/g, '[文件名已隐藏]')
            .replace(/\b[A-Za-z0-9_()-]{2,}\.(?:safetensors|ckpt|pt|pth|bin|gguf|chtt|onnx)\b/gi, '[模型文件名已隐藏]');
    }

    function redactUrlCredentials(text) {
        return String(text)
            .replace(/(https?:\/\/)([^/\s@]*:[^/\s@]+)@/gi, '$1***@')
            .replace(/([?&](?:token|api[_-]?key|key|auth|authorization|access[_-]?token|secret|password)=)[^&#\s"'<>]*/gi, '$1***');
    }

    function sanitizeText(input, secrets = []) {
        let text = input === null || input === undefined ? '' : String(input);
        const list = [...secrets];
        for (const s of list) {
            const val = String(s || '').trim();
            if (val && val.includes(' ')) list.push(val.split(/\s+/).pop());
        }
        const unique = Array.from(new Set(list.map(s => String(s || '').trim()).filter(Boolean)))
            .sort((a, b) => b.length - a.length);
        for (const secret of unique) {
            text = text.split(secret).join('[REDACTED]');
            try {
                const encoded = encodeURIComponent(secret);
                if (encoded !== secret) text = text.split(encoded).join('[REDACTED]');
            } catch (_) { /* ignore */ }
        }
        text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]');
        text = text.replace(/\b(sk|pk|rk|key)-[A-Za-z0-9_-]{8,}\b/g, '$1-[REDACTED]');
        text = redactUrlCredentials(text);
        return scrubRemoteFileNames(text);
    }

    function getProvidersApi() {
        return root?.RPHubImageProviders || globalThis.RPHubImageProviders || null;
    }

    function normalizeBaseUrl(rawBaseUrl) {
        const stripped = String(rawBaseUrl ?? '').trim().replace(/\/+$/, '');
        let parsed;
        try {
            parsed = new URL(stripped);
        } catch (_) {
            throw new Error('未配置有效 Base URL（SD WebUI 地址不能为空且需为合法 http(s) 地址）');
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
        return String(rawBaseUrl).trim().replace(/\/+$/, '');
    }

    // Strict: never fall back to any default domain when baseUrl is missing/empty.
    function resolveBaseUrl(source = {}) {
        const config = isPlainObject(source.config) ? source.config : source;
        const explicit = source.baseUrl !== undefined ? source.baseUrl
            : config.baseUrl !== undefined ? config.baseUrl
                : source.apiUrl !== undefined ? source.apiUrl
                    : config.apiUrl !== undefined ? config.apiUrl : undefined;
        if (explicit === undefined || !String(explicit ?? '').trim()) {
            throw new Error('未配置有效 Base URL（请填写 SD WebUI / Forge 地址）');
        }
        return normalizeBaseUrl(explicit);
    }

    function resolveUrls(config = {}, context = {}) {
        const merged = { ...config };
        if (context.baseUrl !== undefined && merged.baseUrl === undefined) merged.baseUrl = context.baseUrl;
        const baseUrl = resolveBaseUrl(merged);
        const origin = new URL(baseUrl).origin;
        const params = { ...getParams(config), ...getParams(context) };
        const override = context.endpointOverride
            ?? config.endpointOverride
            ?? params.endpointOverride;
        let txt2imgUrl = `${baseUrl}/sdapi/v1/txt2img`;
        if (typeof override === 'string' && override.trim()) {
            const api = getProvidersApi();
            if (api?.resolveValidatedEndpoint) {
                txt2imgUrl = api.resolveValidatedEndpoint(baseUrl, override.trim(), '/sdapi/v1/txt2img');
            } else {
                let resolved;
                try {
                    resolved = new URL(override.trim(), `${baseUrl}/`);
                } catch (_) {
                    throw new Error('无效的 endpointOverride');
                }
                if (resolved.origin !== origin || override.trim().startsWith('//')) {
                    throw new Error('endpointOverride 与 Base URL 不同源，已拒绝跨源请求以保护凭据');
                }
                txt2imgUrl = resolved.href;
            }
        }
        return {
            baseUrl,
            origin,
            txt2imgUrl,
            txt2img: txt2imgUrl,
            modelsUrl: `${baseUrl}/sdapi/v1/sd-models`,
            samplersUrl: `${baseUrl}/sdapi/v1/samplers`
        };
    }

    function resolveContext(context = {}, request = {}) {
        const config = isPlainObject(context.config) ? context.config : context;
        const key = getCredential(config, context, request);
        const fetchImpl = context.fetchImpl || context.fetch
            || (typeof root !== 'undefined' && root.fetch ? root.fetch.bind(root) : globalThis.fetch?.bind(globalThis));
        return { config, key, fetchImpl, signal: request.signal || context.signal };
    }

    function buildPayload(request = {}, context = {}) {
        const config = context.config || context;
        const params = { ...getParams(config), ...(isPlainObject(request.params) ? request.params : {}) };
        const rawPrompt = String(request.prompt ?? request.tag ?? '').trim();
        const artistsRaw = request.customArtists ?? request.artists
            ?? (typeof request.customImageArtists === 'string' ? request.customImageArtists : undefined)
            ?? params.customArtists ?? context.customArtists
            ?? config.customArtists ?? config.customImageArtists ?? '';
        const customArtists = Array.isArray(artistsRaw) ? artistsRaw.join(', ') : String(artistsRaw || '').trim();
        const styleKey = String(request.style ?? params.style ?? context.style ?? config.style ?? '').trim();
        const model = String(request.model ?? params.model ?? context.model ?? config.model ?? '').trim();
        const providersApi = (typeof root !== 'undefined' && root.RPHubImageProviders) || globalThis.RPHubImageProviders;
        // Custom style (or an empty style with custom artists) uses the custom string verbatim;
        // preset keys are resolved to builtin NAI artists and converted to SD weighting syntax.
        let artists = customArtists;
        if (styleKey && styleKey !== 'custom' && providersApi?.resolveNaiStyleArtists) {
            const presetArtists = providersApi.resolveNaiStyleArtists(styleKey, customArtists, model);
            artists = providersApi.convertNaiWeightsToSd
                ? providersApi.convertNaiWeightsToSd(presetArtists)
                : presetArtists;
        }
        const prompt = artists.trim() ? (rawPrompt ? `${artists.trim()}, ${rawPrompt}` : artists.trim()) : rawPrompt;

        const negativeCandidates = [
            request.negativePrompt, request.negative, request.negative_prompt,
            params.negativePrompt, params.negative_prompt, context.negativePrompt, config.negativePrompt
        ];
        const negative = negativeCandidates.find(v => typeof v === 'string') ?? '';

        const sizeRaw = String(request.size ?? params.size ?? context.size ?? config.size ?? config.defaultSize ?? '竖图').trim();
        let dims = SIZE_MAP[sizeRaw];
        if (!dims) {
            const m = sizeRaw.match(/^(\d+)\s*[x×*]\s*(\d+)$/i);
            if (m) dims = { width: Number(m[1]), height: Number(m[2]) };
            else dims = sizeRaw.includes('横') ? SIZE_MAP['横图'] : sizeRaw.includes('方') ? SIZE_MAP['方图'] : SIZE_MAP['竖图'];
        }
        const width = Math.round(Number(request.width ?? params.width ?? dims.width) || dims.width);
        const height = Math.round(Number(request.height ?? params.height ?? dims.height) || dims.height);
        const steps = Number(request.steps ?? params.steps ?? 28) || 28;
        const cfgScale = Number(request.cfg_scale ?? request.scale ?? params.cfg_scale ?? 7);
        const samplerName = request.sampler_name || request.sampler || params.sampler_name || params.sampler || 'DPM++ 2M Karras';
        const seedInput = request.seed ?? params.seed;
        const seed = seedInput !== undefined && seedInput !== null && Number.isFinite(Number(seedInput))
            ? Number(seedInput) : -1;

        const body = {
            prompt,
            negative_prompt: String(negative || ''),
            width,
            height,
            steps,
            cfg_scale: Number.isFinite(cfgScale) ? cfgScale : 7,
            sampler_name: samplerName,
            seed,
            batch_size: 1
        };
        const overrideParams = params.sdParams || params.overrideSettings;
        if (isPlainObject(params.extraBody)) {
            for (const [k, v] of Object.entries(params.extraBody)) {
                if (['prompt', 'negative_prompt', 'width', 'height', 'batch_size'].includes(k)) continue;
                body[k] = v;
            }
        }
        const overrideSettings = isPlainObject(overrideParams) ? { ...overrideParams } : {};
        const selectedModel = String(
            request.model ?? params.model ?? context.model ?? config.model ?? ''
        ).trim();
        if (selectedModel) {
            overrideSettings.sd_model_checkpoint = selectedModel;
        }
        if (Object.keys(overrideSettings).length) body.override_settings = overrideSettings;
        return body;
    }

    function sniffMimeType(bytes) {
        if (bytes && bytes.length >= 8) {
            if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
                && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
        }
        if (bytes && bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
        if (bytes && bytes.length >= 12
            && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
            && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
        return '';
    }

    function base64ToBlob(b64Input) {
        let b64 = String(b64Input || '').trim();
        let mime = '';
        const match = b64.match(/^data:([^;,]+);base64,(.*)$/s);
        if (match) {
            b64 = match[2];
        }
        b64 = b64.replace(/\s+/g, '');
        let bytes;
        if (typeof Buffer !== 'undefined') {
            bytes = new Uint8Array(Buffer.from(b64, 'base64'));
        } else {
            const binary = atob(b64);
            bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        }
        if (!bytes || bytes.byteLength === 0) {
            throw new Error('SD WebUI 返回的图像数据为空');
        }
        mime = sniffMimeType(bytes);
        if (!mime) throw new Error('SD WebUI 返回的内容不是有效的 PNG/JPEG/WebP 图像');
        return { blob: new Blob([bytes], { type: mime }), mimeType: mime };
    }

    function makeHttpError(status, detail, fallbackLabel, secrets) {
        const cleanDetail = sanitizeText(detail || '', secrets).slice(0, 500);
        const prefix = status === 401 || status === 403
            ? `鉴权失败 (${status})`
            : status === 429
                ? `请求过于频繁或额度不足 (${status})`
                : `${fallbackLabel}失败 (HTTP ${status})`;
        const message = cleanDetail && !cleanDetail.includes(prefix) ? `${prefix}: ${cleanDetail}` : prefix;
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
            return json?.detail || json?.message || json?.error?.message
                || (typeof json?.error === 'string' ? json.error : '') || raw;
        } catch (_) {
            return raw;
        }
    }

    async function readJsonResponse(response, secrets, label) {
        const status = Number(response?.status || 0);
        if (!response || response.ok === false || status >= 400) {
            throw makeHttpError(status, await readErrorDetail(response || {}), label, secrets);
        }
        try {
            if (typeof response.json === 'function') return await response.json();
            return JSON.parse(await response.text());
        } catch (err) {
            throw new Error(sanitizeText(`${label}响应解析失败: ${err?.message || err}`, secrets));
        }
    }

    function validate(config = {}, key) {
        const errors = [];
        const authType = getAuthType(config);
        const credential = String(key ?? config.key ?? config.apiKey ?? '').trim();
        if (authType !== 'none' && !credential) errors.push('当前鉴权方式需要填写密钥/凭据');
        if (authType === 'basic' && credential && credential.includes(':')) {
            // user:pass format ok
        }
        try {
            resolveUrls(config);
        } catch (err) {
            if (!errors.includes(err.message)) errors.push(err.message);
        }
        return { valid: errors.length === 0, ok: errors.length === 0, errors, error: errors[0] || null };
    }

    // Non-billing connectivity probe via GET /sdapi/v1/sd-models
    async function probe(context = {}) {
        const ctx = resolveContext(context);
        const startedAt = Date.now();
        try {
            const { modelsUrl } = resolveUrls(ctx.config, context);
            if (typeof ctx.fetchImpl !== 'function') throw new Error('当前环境不支持 fetch');
            const response = await ctx.fetchImpl(modelsUrl, {
                method: 'GET',
                headers: { Accept: 'application/json', ...buildAuthHeaders(ctx.config, ctx.key) },
                signal: ctx.signal,
                redirect: 'error'
            });
            const status = Number(response?.status || 0);
            const authFailed = status === 401 || status === 403;
            const ok = response.ok !== false && status >= 200 && status < 400;
            let message;
            if (ok) message = '连接成功';
            else if (authFailed) message = `鉴权失败 (HTTP ${status})`;
            else message = `服务可达 (HTTP ${status})`;
            if (!ok) {
                const detail = await readErrorDetail(response);
                if (detail) message = sanitizeText(`${message}: ${detail}`, getSecretList(ctx.key));
            }
            return {
                ok,
                reachable: true,
                authFailed,
                status,
                latencyMs: Math.max(0, Date.now() - startedAt),
                message,
                ...(ok ? {} : { error: message })
            };
        } catch (err) {
            const message = sanitizeText(`无法连接到 SD WebUI: ${err?.message || err}`, getSecretList(ctx.key));
            return {
                ok: false,
                reachable: false,
                authFailed: false,
                status: 0,
                latencyMs: Math.max(0, Date.now() - startedAt),
                message,
                error: message
            };
        }
    }

    async function listModels(context = {}) {
        const ctx = resolveContext(context);
        const { modelsUrl } = resolveUrls(ctx.config, context);
        if (typeof ctx.fetchImpl !== 'function') throw new Error('当前环境不支持 fetch');
        let response;
        try {
            response = await ctx.fetchImpl(modelsUrl, {
                method: 'GET',
                headers: { Accept: 'application/json', ...buildAuthHeaders(ctx.config, ctx.key) },
                signal: ctx.signal,
                redirect: 'error'
            });
        } catch (err) {
            throw new Error(sanitizeText(`模型列表请求网络异常: ${err?.message || err}`, getSecretList(ctx.key)));
        }
        const payload = await readJsonResponse(response, getSecretList(ctx.key), '获取模型列表');
        const list = Array.isArray(payload) ? payload : [];
        const models = list
            .map(item => (typeof item === 'string' ? item : item?.title || item?.model_name || item?.name || item?.hash || ''))
            .filter(Boolean);
        // Return array (compatible with both array consumers and service wrapper), or object?
        return models;
    }

    async function listSamplers(context = {}) {
        const ctx = resolveContext(context);
        const { samplersUrl } = resolveUrls(ctx.config, context);
        if (typeof ctx.fetchImpl !== 'function') throw new Error('当前环境不支持 fetch');
        let response;
        try {
            response = await ctx.fetchImpl(samplersUrl, {
                method: 'GET',
                headers: { Accept: 'application/json', ...buildAuthHeaders(ctx.config, ctx.key) },
                signal: ctx.signal,
                redirect: 'error'
            });
        } catch (err) {
            throw new Error(sanitizeText(`采样器列表请求网络异常: ${err?.message || err}`, getSecretList(ctx.key)));
        }
        const payload = await readJsonResponse(response, getSecretList(ctx.key), '获取采样器列表');
        const list = Array.isArray(payload) ? payload : [];
        return list
            .map(item => (typeof item === 'string' ? item : item?.name || item?.title || ''))
            .filter(Boolean);
    }

    async function generate(request = {}, context = {}) {
        const baseConfig = isPlainObject(context.config) ? context.config : (isPlainObject(request.config) ? request.config : context);
        const mergedContext = { ...context, config: { ...baseConfig } };
        if (request.config && isPlainObject(request.config) && !isPlainObject(context.config)) {
            mergedContext.config = { ...context, ...request.config };
        }
        const ctx = resolveContext(mergedContext, request);
        if (!String(request.prompt ?? request.tag ?? '').trim()) {
            throw new Error('生成提示词 (prompt) 不能为空');
        }
        const urls = resolveUrls(mergedContext.config, {
            baseUrl: request.baseUrl !== undefined ? request.baseUrl : context.baseUrl,
            endpointOverride: request.endpointOverride ?? request.params?.endpointOverride
        });
        if (typeof ctx.fetchImpl !== 'function') throw new Error('当前环境不支持 fetch');

        const body = buildPayload(request, mergedContext);
        let response;
        try {
            response = await ctx.fetchImpl(urls.txt2imgUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                    ...buildAuthHeaders(mergedContext.config, ctx.key)
                },
                body: JSON.stringify(body),
                signal: request.signal || ctx.signal,
                redirect: 'error'
            });
        } catch (err) {
            const error = new Error(sanitizeText(`网络请求异常: ${err?.message || err}`, getSecretList(ctx.key)));
            error.code = 'network_error';
            throw error;
        }
        const payload = await readJsonResponse(response, getSecretList(ctx.key), '图像生成');
        const first = Array.isArray(payload?.images) ? payload.images[0] : undefined;
        if (!first || typeof first !== 'string') {
            throw new Error('SD WebUI 响应中未找到 images[0] 图像数据');
        }
        const { blob, mimeType } = base64ToBlob(first);
        return { status: 'done', blob, mimeType, width: body.width, height: body.height };
    }

    const driver = {
        id: 'sd-webui',
        capabilities,
        validate,
        probe,
        listModels,
        listSamplers,
        getSamplers: listSamplers,
        generate,
        buildPayload,
        resolveUrls,
        base64ToBlob
    };

    if (root) {
        root.RPHubImageDrivers = root.RPHubImageDrivers || {};
        root.RPHubImageDrivers['sd-webui'] = driver;
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = driver;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
