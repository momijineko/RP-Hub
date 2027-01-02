/*
 * AIHubMix 生图驱动（默认统一网关 /ai/v1，兼容旧版 /v1 OpenAI 路由）
 * 挂载到 window.RPHubImageDrivers['aihubmix']，并兼容 CommonJS。
 */
(function (root) {
    'use strict';

    const DEFAULT_BASE_URL = 'https://aihubmix.com/ai/v1';
    const LEGACY_BASE_URL = 'https://aihubmix.com/v1';
    const DEFAULT_MODELS_URL = 'https://aihubmix.com/v1/models';
    const AUTH_TYPES = ['bearer', 'api-key', 'none'];
    const SIZE_PRESETS = {
        '竖图': '832x1216',
        '竖': '832x1216',
        '横图': '1216x832',
        '横': '1216x832',
        '方图': '1024x1024',
        '方': '1024x1024',
        auto: 'auto'
    };
    const DALLE_2_MODEL_RE = /(?:^|[-_/.:])dall[-_]?e[-_]?2(?:[-_/.:]|$)/i;
    const DALLE_3_MODEL_RE = /(?:^|[-_/.:])dall[-_]?e[-_]?3(?:[-_/.:]|$)/i;
    const GPT_IMAGE_1_MODEL_RE = /(?:^|[-_/.:])gpt[-_]?image[-_]?1(?:(?:\.5)|[-_]?mini)?(?![.\d])(?:[-_/.:]|$)/i;
    const GPT_IMAGE_MODEL_RE = /(?:^|[-_/.:])(?:gpt[-_]?image|chatgpt[-_]?image)/i;
    const DALLE_2_SIZES = { portrait: '1024x1024', landscape: '1024x1024', square: '1024x1024' };
    const DALLE_3_SIZES = { portrait: '1024x1792', landscape: '1792x1024', square: '1024x1024' };
    const GPT_IMAGE_1_SIZES = { portrait: '1024x1536', landscape: '1536x1024', square: '1024x1024' };
    const DALLE_3_ALLOWED_SIZES = new Set(['1024x1024', '1024x1792', '1792x1024']);
    const GPT_IMAGE_1_ALLOWED_SIZES = new Set(['1024x1024', '1024x1536', '1536x1024']);
    const RESOLUTION_TIERS = {
        '1k': { default: { portrait: '832x1216', landscape: '1216x832', square: '1024x1024' }, gpt: { portrait: '1024x1536', landscape: '1536x1024', square: '1024x1024' } },
        '2k': { default: { portrait: '1408x2048', landscape: '2048x1408', square: '2048x2048' }, gpt: { portrait: '1536x2304', landscape: '2304x1536', square: '2048x2048' } },
        '4k': { default: { portrait: '2160x3840', landscape: '3840x2160', square: '2880x2880' }, gpt: { portrait: '2160x3840', landscape: '3840x2160', square: '2880x2880' } }
    };
    const DEFAULT_SIZE = '1024x1024';

    function isPlainObject(value) {
        if (!value || typeof value !== 'object') return false;
        const proto = Object.getPrototypeOf(value);
        return proto === Object.prototype || proto === null;
    }

    function getParams(config) {
        return isPlainObject(config?.params) ? config.params : {};
    }

    function getAuthType(config) {
        const authType = String(config?.authType || getParams(config).authType || 'bearer').toLowerCase();
        return AUTH_TYPES.includes(authType) ? authType : 'bearer';
    }

    function getApiKey(config, key) {
        if (typeof key === 'string' && key.trim()) return key.trim();
        const candidate = config?.key ?? config?.apiKey ?? config?.token ?? '';
        return typeof candidate === 'string' ? candidate.trim() : '';
    }

    function buildAuthHeaders(config, key) {
        const apiKey = getApiKey(config, key);
        const authType = getAuthType(config);
        if (authType === 'none' || !apiKey) return {};
        if (authType === 'api-key') return { 'X-API-Key': apiKey };
        return { Authorization: `Bearer ${apiKey}` };
    }

    function sanitizeText(input, secrets = []) {
        let text = typeof input === 'string' ? input : String(input ?? '');
        const uniqueSecrets = Array.from(new Set(secrets.filter(s => typeof s === 'string' && s.trim().length >= 4)))
            .sort((a, b) => b.length - a.length);
        for (const secret of uniqueSecrets) {
            text = text.split(secret).join('[REDACTED]');
            try {
                const encoded = encodeURIComponent(secret);
                if (encoded !== secret) text = text.split(encoded).join('[REDACTED]');
            } catch (_) { /* ignore */ }
        }
        text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]');
        text = text.replace(/\b(sk|pk|rk|key)-[A-Za-z0-9_-]{8,}\b/g, '$1-[REDACTED]');
        text = text.replace(/([?&](?:api[_-]?key|key|token|access[_-]?token|auth|authorization|secret|password|sign|signature|credential)=)[^&\s"'<>#]+/gi, '$1[REDACTED]');
        return text;
    }

    function redactUrl(rawUrl) {
        try {
            const url = new URL(rawUrl);
            for (const name of Array.from(url.searchParams.keys())) {
                if (/key|token|auth|secret|password|sign|credential/i.test(name)) {
                    url.searchParams.set(name, '[REDACTED]');
                }
            }
            return url.href;
        } catch (_) {
            return sanitizeText(rawUrl);
        }
    }

    function isHttpUrl(value) {
        try {
            const u = new URL(value);
            return u.protocol === 'http:' || u.protocol === 'https:';
        } catch (_) {
            return false;
        }
    }

    function stripTrailingSlashes(value) {
        return String(value || '').trim().replace(/\/+$/, '');
    }

    function getProvidersApi() {
        return root?.RPHubImageProviders || globalThis.RPHubImageProviders || null;
    }

    function sanitizeEndpointOverrideLocal(endpoint) {
        const api = getProvidersApi();
        if (api?.sanitizeEndpointOverride) return api.sanitizeEndpointOverride(endpoint);
        return String(endpoint || '').trim().replace(/([?&])(?:token|api_?key|api-key|key|auth|authorization|secret)=[^&#]*&?/gi, '$1').replace(/[?&]$/, '');
    }

    function resolveBaseUrlInput(config = {}) {
        const providerId = String(config.providerId || config.id || '');
        const isCustom = providerId === 'custom' || (providerId !== 'aihubmix' && providerId !== '');
        const explicit = config.baseUrl !== undefined ? config.baseUrl
            : config.apiUrl !== undefined ? config.apiUrl : undefined;
        if (explicit !== undefined) {
            const trimmed = String(explicit ?? '').trim();
            if (trimmed) return trimmed;
            throw new Error('未配置有效 Base URL');
        }
        if (isCustom) throw new Error('未配置有效 Base URL');
        return '';
    }

    function getEndpointMode(config) {
        const params = getParams(config);
        if (String(params.endpointMode || '').toLowerCase() === 'openai-legacy') return 'openai-legacy';
        return 'unified';
    }

    function normalizeBaseUrl(rawBaseUrl, endpointMode = 'unified') {
        const input = String(rawBaseUrl ?? '').trim();
        if (!input) throw new Error('未配置有效 Base URL');
        const path = stripTrailingSlashes(String(input).split(/[?#]/, 1)[0]);
        const base = stripTrailingSlashes(path.replace(/\/images\/generations$/i, ''));
        let parsed;
        try {
            parsed = new URL(base);
        } catch (_) {
            throw new Error(`无效的 Base URL: ${sanitizeText(base)}`);
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('Base URL 仅支持 http/https 协议');
        }
        if (/\/ai\/v1$/i.test(parsed.pathname)) {
            // 已是统一网关路径
        } else if (/\/v1$/i.test(parsed.pathname)) {
            // 已是 /v1 路径
        } else {
            parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}${endpointMode === 'openai-legacy' ? '/v1' : '/ai/v1'}`;
        }
        return stripTrailingSlashes(parsed.href.replace(/\?.*$/, ''));
    }

    function normalizeEndpoint(config = {}) {
        const params = getParams(config);
        const endpointMode = getEndpointMode(config);
        const rawInput = resolveBaseUrlInput(config);
        let baseUrl = rawInput
            ? normalizeBaseUrl(rawInput, endpointMode)
            : normalizeBaseUrl(endpointMode === 'openai-legacy' ? LEGACY_BASE_URL : DEFAULT_BASE_URL, endpointMode);
        const isLegacyBase = /\/v1$/i.test(baseUrl) && !/\/ai\/v1$/i.test(baseUrl);
        const effectiveMode = endpointMode === 'openai-legacy' || isLegacyBase ? 'openai-legacy' : 'unified';

        // 若明确选了 legacy 模式但 baseUrl 仍是默认统一路径，自动对齐到 /v1
        if (endpointMode === 'openai-legacy' && /\/ai\/v1$/i.test(baseUrl) && baseUrl === DEFAULT_BASE_URL) {
            baseUrl = LEGACY_BASE_URL;
        }

        let generationsUrl = `${baseUrl}/images/generations`;
        const override = typeof params.endpointOverride === 'string' ? params.endpointOverride.trim() : '';
        if (override) {
            const cleanOverride = sanitizeEndpointOverrideLocal(override);
            try {
                if (/^https?:\/\//i.test(cleanOverride)) generationsUrl = new URL(cleanOverride).href;
                else if (cleanOverride.startsWith('/')) generationsUrl = new URL(cleanOverride, new URL(baseUrl).origin).href;
                else generationsUrl = new URL(cleanOverride, `${baseUrl}/`).href;
            } catch (_) {
                throw new Error(`无效的 endpointOverride: ${sanitizeText(cleanOverride)}`);
            }
            if (new URL(generationsUrl).origin !== new URL(baseUrl).origin) {
                throw new Error('endpointOverride 与 Base URL 不同源，已拒绝跨源请求以保护 API Key');
            }
        }

        let modelsUrl = DEFAULT_MODELS_URL;
        try {
            const parsed = new URL(baseUrl);
            if (parsed.origin !== new URL(DEFAULT_BASE_URL).origin) {
                modelsUrl = `${parsed.origin}/v1/models`;
            }
        } catch (_) { /* use default */ }

        const result = {
            baseUrl,
            generationsUrl,
            endpoint: generationsUrl,
            modelsUrl,
            endpointMode: effectiveMode
        };
        Object.defineProperty(result, 'toString', {
            value: () => generationsUrl,
            enumerable: false
        });
        return result;
    }

    function resolveSizePalette(resolution = '1k', model = '') {
        const modelStr = String(model || '');
        if (DALLE_2_MODEL_RE.test(modelStr)) return DALLE_2_SIZES;
        if (DALLE_3_MODEL_RE.test(modelStr)) return DALLE_3_SIZES;
        if (GPT_IMAGE_1_MODEL_RE.test(modelStr)) return GPT_IMAGE_1_SIZES;
        const tierKey = String(resolution || '1k').trim().toLowerCase();
        const tier = RESOLUTION_TIERS[tierKey] || RESOLUTION_TIERS['1k'];
        return GPT_IMAGE_MODEL_RE.test(modelStr) ? tier.gpt : tier.default;
    }

    function clampSizeForModel(value, modelStr) {
        if (DALLE_2_MODEL_RE.test(modelStr)) return '1024x1024';
        const isDalle3 = DALLE_3_MODEL_RE.test(modelStr);
        const isGptImage1 = !isDalle3 && GPT_IMAGE_1_MODEL_RE.test(modelStr);
        if (!isDalle3 && !isGptImage1) return value;

        const str = String(value || '').trim();
        if (str.toLowerCase() === 'auto') {
            return isDalle3 ? '1024x1024' : 'auto';
        }
        if (isDalle3 && DALLE_3_ALLOWED_SIZES.has(str)) return str;
        if (isGptImage1 && GPT_IMAGE_1_ALLOWED_SIZES.has(str)) return str;

        const match = str.match(/^(\d+)\s*[x×*]\s*(\d+)$/i);
        if (match) {
            const w = Number(match[1]);
            const h = Number(match[2]);
            if (w > h) return isDalle3 ? DALLE_3_SIZES.landscape : GPT_IMAGE_1_SIZES.landscape;
            if (h > w) return isDalle3 ? DALLE_3_SIZES.portrait : GPT_IMAGE_1_SIZES.portrait;
        }
        return '1024x1024';
    }

    function normalizeSize(size, fallback = DEFAULT_SIZE, resolution = '1k', model = '') {
        const modelStr = String(model || '');
        if (DALLE_2_MODEL_RE.test(modelStr)) return '1024x1024';
        let resolved;
        if (size && typeof size === 'object') {
            const w = Number(size.width);
            const h = Number(size.height);
            if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
                resolved = `${Math.round(w)}x${Math.round(h)}`;
            } else {
                resolved = fallback;
            }
        } else {
            const raw = String(size || '').trim();
            if (!raw) {
                resolved = fallback;
            } else if (raw.toLowerCase() === 'auto') {
                resolved = 'auto';
            } else {
                const palette = resolveSizePalette(resolution, model);
                if (raw === '竖图' || raw === '竖') resolved = palette.portrait;
                else if (raw === '横图' || raw === '横') resolved = palette.landscape;
                else if (raw === '方图' || raw === '方') resolved = palette.square;
                else if (SIZE_PRESETS[raw]) resolved = SIZE_PRESETS[raw];
                else {
                    const match = raw.match(/^(\d+)\s*[x×*]\s*(\d+)$/i);
                    resolved = match ? `${Number(match[1])}x${Number(match[2])}` : raw;
                }
            }
        }
        return clampSizeForModel(resolved, modelStr);
    }

    function resolveValidModeration(...candidates) {
        for (const candidate of candidates) {
            if (typeof candidate !== 'string') continue;
            const normalized = candidate.trim().toLowerCase();
            if (normalized === 'auto' || normalized === 'low') return normalized;
        }
        return '';
    }

    function sizeToAspectRatio(size) {
        const match = String(size || '').match(/^(\d+)x(\d+)$/i);
        if (!match) return '';
        const w = Number(match[1]);
        const h = Number(match[2]);
        if (!w || !h) return '';
        if (w === h) return '1:1';
        // 常见生图比例归一
        const r = w / h;
        if (Math.abs(r - 2 / 3) < 0.03) return '2:3';
        if (Math.abs(r - 3 / 2) < 0.03) return '3:2';
        if (Math.abs(r - 9 / 16) < 0.03) return '9:16';
        if (Math.abs(r - 16 / 9) < 0.03) return '16:9';
        let a = w, b = h;
        while (b) { const t = a % b; a = b; b = t; }
        return `${w / a}:${h / a}`;
    }

    function resolveContext(context = {}) {
        const config = isPlainObject(context.config) ? context.config : context;
        const key = context.key ?? context.apiKey ?? context.token ?? config?.key ?? config?.apiKey ?? '';
        const fetchImpl = context.fetchImpl || context.fetch || root.fetch?.bind(root) || globalThis.fetch?.bind(globalThis);
        return { config, key, fetchImpl, signal: context.signal };
    }

    async function parseErrorResponse(response, key, fallbackLabel) {
        let raw = '';
        try {
            if (typeof response.text === 'function') raw = await response.text();
            else if (typeof response.json === 'function') raw = JSON.stringify(await response.json());
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
        }
        let detail = raw;
        try {
            const json = JSON.parse(raw);
            detail = json?.error?.message || (typeof json?.error === 'string' ? json.error : '') || json?.message || raw;
        } catch (_) { /* not JSON */ }
        const status = Number(response.status || 0);
        const cleanDetail = sanitizeText(detail || `${fallbackLabel} HTTP ${status}`, [key]).slice(0, 500);
        const prefix = status === 401 || status === 403
            ? `鉴权失败 (${status})`
            : status === 429
                ? `请求过于频繁或额度不足 (${status})`
                : `${fallbackLabel}失败 (HTTP ${status})`;
        const error = new Error(cleanDetail && !cleanDetail.includes(prefix) ? `${prefix}: ${cleanDetail}` : prefix);
        error.status = status;
        error.code = status === 401 || status === 403 ? 'auth_error' : status === 429 ? 'rate_limit' : 'http_error';
        return error;
    }

    async function readJsonResponse(response, key, label) {
        if (!response || response.ok === false || Number(response.status) >= 400) {
            throw await parseErrorResponse(response || {}, key, label);
        }
        try {
            if (typeof response.json === 'function') return await response.json();
            const text = typeof response.text === 'function' ? await response.text() : '';
            return text ? JSON.parse(text) : {};
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            throw new Error(sanitizeText(`${label}响应解析失败: ${err?.message || err}`, [key]));
        }
    }

    function sniffMimeType(bytes) {
        if (bytes && bytes.length >= 4) {
            if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
            if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
            if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
        }
        return 'image/png';
    }

    function base64ToBlob(b64Input, mimeHint) {
        let b64 = String(b64Input || '').trim();
        let mime = mimeHint || '';
        const dataUriMatch = b64.match(/^data:([^;,]+);base64,(.*)$/s);
        if (dataUriMatch) {
            mime = mime || dataUriMatch[1];
            b64 = dataUriMatch[2];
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
        mime = mime || sniffMimeType(bytes);
        return { blob: new Blob([bytes], { type: mime }), mimeType: mime };
    }

    function guessImageMimeFromUrl(url) {
        try {
            const ext = new URL(url).pathname.match(/\.(png|jpe?g|webp|gif)$/i)?.[1]?.toLowerCase();
            if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
            if (ext === 'png') return 'image/png';
            if (ext === 'webp') return 'image/webp';
            if (ext === 'gif') return 'image/gif';
        } catch (_) { /* ignore */ }
        return 'image/png';
    }

    function toPersistedImageUrl(rawUrl) {
        try {
            const url = new URL(rawUrl);
            for (const name of Array.from(url.searchParams.keys())) {
                if (/key|token|auth|secret|password|sign|credential|expires/i.test(name)) {
                    url.searchParams.delete(name);
                }
            }
            return url.href;
        } catch (_) {
            return '';
        }
    }

    async function resolveImageItem(item, context) {
        if (!item || typeof item !== 'object') throw new Error('图像接口返回为空');
        const width = Number(item.width) || undefined;
        const height = Number(item.height) || undefined;
        if (item.b64_json) {
            const { blob, mimeType } = base64ToBlob(item.b64_json, item.mime_type);
            return { status: 'done', blob, mimeType, width, height };
        }
        if (item.url) {
            // 下载使用原始未改写的签名 URL；持久化 imageUrl 去除凭据参数
            const rawImageUrl = String(item.url).trim();
            const imageUrl = toPersistedImageUrl(rawImageUrl);
            const fallbackMime = guessImageMimeFromUrl(rawImageUrl);
            if (!isHttpUrl(rawImageUrl) || !context.fetchImpl) {
                return { status: 'done', imageUrl, mimeType: fallbackMime, width, height };
            }
            try {
                // 下载第三方图片绝不转发 Authorization / X-API-Key 头
                const imgResp = await context.fetchImpl(rawImageUrl, {
                    method: 'GET',
                    headers: { Accept: 'image/*' },
                    credentials: 'omit',
                    signal: context.signal
                });
                if (imgResp && imgResp.ok !== false && Number(imgResp.status || 200) < 400 && typeof imgResp.blob === 'function') {
                    const blob = await imgResp.blob();
                    const headerType = imgResp.headers?.get ? imgResp.headers.get('content-type') : imgResp.headers?.['content-type'];
                    const mimeType = (blob.type && /image\//.test(blob.type)) ? blob.type : (headerType || fallbackMime);
                    return { status: 'done', blob, mimeType, imageUrl, width, height };
                }
            } catch (err) {
                if (err?.name === 'AbortError') throw err;
                // CORS 失败时回退 URL 展示
            }
            let imageUrlStripped = false;
            try {
                const parsedRaw = new URL(rawImageUrl);
                imageUrlStripped = Boolean(parsedRaw.search || parsedRaw.hash || parsedRaw.username || parsedRaw.password);
            } catch (_) {
                imageUrlStripped = /[?#]/.test(String(rawImageUrl));
            }
            return { status: 'done', imageUrl, mimeType: fallbackMime, width, height, ...(imageUrlStripped ? { imageUrlStripped: true } : {}) };
        }
        throw new Error('接口未返回 b64_json 或 url 图像数据');
    }

    function normalizeModelList(payload) {
        const list = Array.isArray(payload) ? payload : (Array.isArray(payload?.data) ? payload.data : []);
        return list
            .map(item => typeof item === 'string' ? item : (item?.id || item?.name || ''))
            .filter(id => typeof id === 'string' && id.trim())
            .map(id => id.trim());
    }

    // 仅 GPT Image 系列适合在原生图片接口之外增加自然语言提示词改写。
    function isGptImageModel(model) {
        return GPT_IMAGE_MODEL_RE.test(String(model || '').trim());
    }

    async function listModels(context = {}) {
        const ctx = resolveContext(context);
        const { modelsUrl } = normalizeEndpoint(ctx.config);
        if (typeof ctx.fetchImpl !== 'function') throw new Error('当前环境不支持 fetch');
        let response;
        try {
            response = await ctx.fetchImpl(modelsUrl, {
                method: 'GET',
                headers: { ...buildAuthHeaders(ctx.config, ctx.key), Accept: 'application/json' },
                signal: ctx.signal
            });
        } catch (err) {
            throw new Error(sanitizeText(`模型列表请求网络异常: ${err?.message || err}`, [ctx.key]));
        }
        if ((Number(response?.status) === 404 || Number(response?.status) === 405) && response.ok === false) {
            return [];
        }
        const payload = await readJsonResponse(response, ctx.key, '获取模型列表');
        return normalizeModelList(payload);
    }

    async function probe(context = {}) {
        const ctx = resolveContext(context);
        const startedAt = Date.now();
        try {
            const { modelsUrl } = normalizeEndpoint(ctx.config);
            if (typeof ctx.fetchImpl !== 'function') throw new Error('当前环境不支持 fetch');
            const response = await ctx.fetchImpl(modelsUrl, {
                method: 'GET',
                headers: { ...buildAuthHeaders(ctx.config, ctx.key), Accept: 'application/json' },
                signal: ctx.signal
            });
            const status = Number(response?.status || 0);
            if (status === 401 || status === 403 || (!response.ok && status !== 404 && status !== 405)) {
                const err = await parseErrorResponse(response, ctx.key, '连通性检测');
                return {
                    ok: false,
                    reachable: status !== 0,
                    authFailed: status === 401 || status === 403,
                    status,
                    latencyMs: Date.now() - startedAt,
                    error: err.message,
                    message: err.message
                };
            }
            if (status === 404 || status === 405 || response.ok === false) {
                return {
                    ok: true,
                    reachable: true,
                    authFailed: false,
                    modelsSupported: false,
                    status: status || 404,
                    latencyMs: Date.now() - startedAt,
                    message: '服务可达（鉴权通过），但未提供 /models 模型列表接口'
                };
            }
            const payload = await readJsonResponse(response, ctx.key, '连通性检测');
            const models = normalizeModelList(payload);
            return {
                ok: true,
                reachable: true,
                authFailed: false,
                modelsSupported: true,
                models,
                status,
                latencyMs: Date.now() - startedAt,
                message: `连接成功，获取到 ${models.length} 个模型`
            };
        } catch (err) {
            const message = sanitizeText(err?.message || String(err), [ctx.key]);
            return {
                ok: false,
                reachable: false,
                authFailed: false,
                latencyMs: Date.now() - startedAt,
                error: message,
                message
            };
        }
    }

    function validate(config = {}, key) {
        const errors = [];
        const apiKey = getApiKey(config, key);
        const authType = getAuthType(config);
        if (authType !== 'none' && !apiKey) errors.push('请填写 API Key');
        try {
            normalizeEndpoint(config);
        } catch (err) {
            errors.push(err.message);
        }
        return { valid: errors.length === 0, ok: errors.length === 0, errors, error: errors[0] || null };
    }

    const getResponsesApi = () => {
        if (root && root.RPHubGptResponses) return root.RPHubGptResponses;
        if (typeof module !== 'undefined' && module.exports && typeof require === 'function') {
            try { return require('./gpt-responses.js'); } catch (_) { return null; }
        }
        return null;
    };

    // 可选 Responses 模式：instructions 放稳定系统设定，input 放当前画面。
    // 中转明确不支持时返回 null，调用方自动退回 /images/generations。
    async function tryResponsesGeneration(ctx, config, params, request, options = {}) {
        if (String(params.gptApiMode || '').trim().toLowerCase() !== 'responses') return null;
        if (!isGptImageModel(options.model)) return null;
        const api = getResponsesApi();
        if (!api || typeof api.requestImage !== 'function') {
            const error = new Error('Responses API 支持模块未加载，无法使用 Responses 模式');
            error.code = 'config_error';
            throw error;
        }
        const responsesModel = String(params.responsesModel || '').trim();
        if (!responsesModel) {
            const error = new Error('Responses 模式需要在图片设置中填写 Responses 文本模型（如 gpt-5 / gpt-4o）');
            error.code = 'config_error';
            throw error;
        }
        const tool = api.buildImageTool({
            model: options.model,
            size: options.size,
            quality: options.quality,
            moderation: options.moderation,
            outputFormat: params.output_format || params.outputFormat,
            outputCompression: params.outputCompression ?? params.output_compression,
            background: params.background
        });
        const useInstructions = params.responsesUseInstructions !== false;
        const customInstructions = String(params.responsesInstructions || '').trim();
        const instructions = useInstructions ? (customInstructions || api.DEFAULT_INSTRUCTIONS) : '';
        const body = {
            model: responsesModel,
            input: options.prompt,
            tools: [tool],
            tool_choice: 'required',
            stream: true
        };
        if (instructions) body.instructions = instructions;
        const url = `${options.endpoint.baseUrl}/responses`;
        const headers = {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream, application/json',
            ...buildAuthHeaders(config, ctx.key)
        };
        const callerSignal = request.signal || ctx.signal;
        const timeout = new AbortController();
        const configuredTimeout = Number(request.timeoutMs ?? params.timeoutMs);
        const timeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : 180000;
        const signal = callerSignal ? AbortSignal.any([callerSignal, timeout.signal]) : timeout.signal;
        const timer = setTimeout(() => timeout.abort(), timeoutMs);
        try {
            const item = await api.requestImage({
                fetchImpl: ctx.fetchImpl,
                url,
                headers,
                body,
                signal,
                onProgress: percent => {
                    if (typeof request.onProgress === 'function') {
                        request.onProgress({ status: 'running', progress: percent });
                    }
                }
            });
            const result = await resolveImageItem(item, { ...ctx, signal });
            signal.throwIfAborted();
            return { ...result, apiMode: 'responses' };
        } catch (error) {
            if (timeout.signal.aborted && !callerSignal?.aborted) {
                throw Object.assign(new Error('Responses 图像生成超时'), { code: 'timeout' });
            }
            const aborted = Boolean(error?.aborted || error?.name === 'AbortError'
                || request.signal?.aborted || ctx.signal?.aborted);
            if (error?.fallbackSafe && !aborted) {
                if (typeof request.onProgress === 'function') request.onProgress({ status: 'running', progress: 0 });
                return null;
            }
            if (aborted) {
                const abortError = new Error('图片生成已取消');
                abortError.name = 'AbortError';
                throw abortError;
            }
            const status = Number(error?.status || 0);
            const detail = sanitizeText(error?.detail || error?.message || 'Responses 生图失败', [ctx.key]).slice(0, 500);
            const prefix = status === 401 || status === 403
                ? `鉴权失败 (${status})`
                : status === 429
                    ? `请求过于频繁或额度不足 (${status})`
                    : `Responses 图像生成失败${status ? ` (HTTP ${status})` : ''}`;
            const wrapped = new Error(detail && !detail.includes(prefix) ? `${prefix}: ${detail}` : (detail || prefix));
            wrapped.status = status;
            wrapped.code = error?.code === 'network_error' || error?.code === 'config_error'
                ? error.code
                : status === 401 || status === 403
                    ? 'auth_error'
                    : status === 429
                        ? 'rate_limit'
                        : 'http_error';
            throw wrapped;
        } finally {
            clearTimeout(timer);
        }
    }

    function inputImageToBlob(inputImage) {
        if (typeof Blob === 'undefined') throw new Error('当前环境不支持图片上传');
        const supported = /^image\/(png|jpe?g|webp)$/i;
        if (inputImage instanceof Blob) {
            if (!inputImage.size || !supported.test(inputImage.type)) throw new Error('无效的参考图数据或图片类型');
            return inputImage;
        }
        const raw = typeof inputImage === 'string' ? inputImage.trim() : '';
        if (!raw) throw new Error('缺少参考图数据（inputImage）');
        const match = raw.match(/^data:([^;,]+);base64,(.*)$/is);
        const mime = match ? match[1] : 'image/png';
        const encoded = (match ? match[2] : raw).replace(/\s+/g, '');
        if (!supported.test(mime) || !encoded) throw new Error('无效的参考图数据');
        let bin;
        try {
            bin = atob(encoded);
        } catch (_) {
            throw new Error('无效的参考图数据');
        }
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Blob([bytes], { type: mime });
    }

    function makeEditFilename(mimeType) {
        const mime = String(mimeType || '').toLowerCase();
        const ext = mime === 'image/jpeg' || mime === 'image/jpg'
            ? '.jpg'
            : (mime === 'image/webp' ? '.webp' : '.png');
        let token = '';
        try {
            if (root?.crypto?.randomUUID) token = root.crypto.randomUUID().replace(/-/g, '');
        } catch (_) { /* fallback */ }
        if (!token) token = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
        return `rphub_edit_${token}${ext}`;
    }

    function buildEditsUrl(baseUrl, generationsUrl) {
        const url = new URL(generationsUrl);
        if (url.origin !== new URL(baseUrl).origin) {
            throw new Error('edits 端点与 Base URL 不同源，已拒绝跨源请求以保护 API Key');
        }
        if (!/\/images\/(generations|edits)\/*$/i.test(url.pathname)) {
            return baseUrl + '/images/edits';
        }
        url.pathname = url.pathname.replace(/\/images\/(generations|edits)\/*$/i, '/images/edits');
        url.hash = '';
        return url.href;
    }

    function buildEditFormData(inputImage, fields = {}) {
        if (typeof FormData === 'undefined') throw new Error('当前环境不支持 FormData 图片上传');
        const blob = inputImageToBlob(inputImage);
        const form = new FormData();
        form.append('model', String(fields.model || ''));
        form.append('prompt', String(fields.prompt || ''));
        form.append('n', '1');
        form.append('image', blob, makeEditFilename(blob.type));
        if (fields.size && String(fields.size).trim()) form.append('size', String(fields.size).trim());
        if (fields.quality && String(fields.quality).trim()) form.append('quality', String(fields.quality).trim());
        if (fields.responseFormat && String(fields.responseFormat).trim()) {
            form.append('response_format', String(fields.responseFormat).trim());
        }
        if (fields.moderation && String(fields.moderation).trim()) {
            form.append('moderation', String(fields.moderation).trim());
        }
        return form;
    }

    async function generate(request = {}, context = {}) {
        const ctx = resolveContext(context);
        const config = ctx.config || {};
        const params = { ...getParams(config), ...(isPlainObject(request.params) ? request.params : {}) };
        const endpoint = normalizeEndpoint({ ...config, params });
        const model = String(request.model || config.model || params.model || '').trim();
        const rawPrompt = request.prompt ?? request.tag ?? params.prompt ?? '';
        let prompt = String(rawPrompt || '').trim();
        if (!prompt) throw new Error('生成提示词 (prompt) 不能为空');
        const artists = request.customArtists ?? request.artists ?? params.customArtists ?? config.customArtists;
        if (typeof artists === 'string' && artists.trim()) prompt = `${artists.trim()}, ${prompt}`;
        if (!model) throw new Error('生图模型 (model) 不能为空');
        if (typeof ctx.fetchImpl !== 'function') throw new Error('当前环境不支持 fetch');

        const resolution = request.resolution || params.resolution || config.resolution || '1k';
        const size = normalizeSize(request.size || params.size || config.size, DEFAULT_SIZE, resolution, model);
        const body = { model, prompt, n: 1, size };

        const wantAspectRatio = params.useAspectRatio !== undefined
            ? Boolean(params.useAspectRatio)
            : endpoint.endpointMode !== 'openai-legacy';

        const negativePrompt = request.negativePrompt ?? request.negative_prompt ?? params.negativePrompt ?? params.negative_prompt;
        if (typeof negativePrompt === 'string' && negativePrompt.trim()) {
            body.negative_prompt = negativePrompt.trim();
        }

        const rawSeed = request.seed ?? params.seed;
        if (rawSeed !== undefined && rawSeed !== null && String(rawSeed).trim() !== '') {
            const seed = Number(rawSeed);
            if (Number.isFinite(seed)) body.seed = seed;
        }

        const responseFormat = request.responseFormat || params.responseFormat;
        if (responseFormat) body.response_format = String(responseFormat);
        const quality = request.quality || params.quality;
        if (quality) body.quality = quality;
        const isGptImageModel = GPT_IMAGE_MODEL_RE.test(model);
        const extraBody = isPlainObject(params.extraBody) ? params.extraBody : null;
        if (extraBody) {
            for (const [k, v] of Object.entries(extraBody)) {
                if (k === 'model' || k === 'prompt' || k === 'n') continue;
                body[k] = v;
            }
        }
        body.size = normalizeSize(body.size, DEFAULT_SIZE, resolution, model);
        if (!isGptImageModel) {
            delete body.moderation;
        } else {
            const resolvedModeration = resolveValidModeration(
                request.moderation,
                params.moderation,
                extraBody?.moderation
            );
            if (resolvedModeration) body.moderation = resolvedModeration;
            else delete body.moderation;
        }
        const inputImage = request.inputImage ?? params.inputImage;
        if (inputImage != null) {
            const signal = request.signal || ctx.signal;
            signal?.throwIfAborted();
            const editsUrl = buildEditsUrl(endpoint.baseUrl, endpoint.generationsUrl);
            const formData = buildEditFormData(inputImage, {
                model,
                prompt,
                size: body.size,
                quality: body.quality,
                responseFormat: isGptImageModel ? undefined : body.response_format,
                moderation: body.moderation
            });
            let editResponse;
            try {
                editResponse = await ctx.fetchImpl(editsUrl, {
                    method: 'POST',
                    headers: {
                        Accept: 'application/json',
                        ...buildAuthHeaders(config, ctx.key)
                    },
                    body: formData,
                    redirect: 'error',
                    credentials: 'omit',
                    signal
                });
            } catch (err) {
                const error = new Error(sanitizeText(`网络请求异常: ${err?.message || err}`, [ctx.key]));
                error.code = err?.name === 'AbortError' ? 'ABORTED' : 'network_error';
                if (err?.name === 'AbortError') error.name = 'AbortError';
                throw error;
            }
            const editPayload = await readJsonResponse(editResponse, ctx.key, 'AIHubMix 图像编辑');
            const editItem = Array.isArray(editPayload?.data)
                ? editPayload.data[0]
                : (editPayload?.data && typeof editPayload.data === 'object' ? editPayload.data : editPayload);
            signal?.throwIfAborted();
            const editResult = await resolveImageItem(editItem, { ...ctx, signal });
            signal?.throwIfAborted();
            return { ...editResult, apiMode: 'edits' };
        }

        const finalSizeStr = String(body.size || '').trim();
        if (finalSizeStr.toLowerCase() === 'auto') {
            delete body.aspect_ratio;
        } else if (finalSizeStr) {
            const derivedRatio = sizeToAspectRatio(finalSizeStr);
            if (derivedRatio && (wantAspectRatio || 'aspect_ratio' in body)) {
                const sizeMatch = finalSizeStr.match(/^(\d+)\s*[x×*]\s*(\d+)$/i);
                const ratioMatch = String(body.aspect_ratio || '').trim().match(/^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/);
                const ratioMatchesSize = Boolean(
                    sizeMatch && ratioMatch
                    && Number(sizeMatch[2]) > 0 && Number(ratioMatch[2]) > 0
                    && Math.abs(Number(sizeMatch[1]) / Number(sizeMatch[2]) - Number(ratioMatch[1]) / Number(ratioMatch[2])) < 0.01
                );
                if (!ratioMatchesSize) body.aspect_ratio = derivedRatio;
            }
        }

        const responsesResult = await tryResponsesGeneration(ctx, config, params, request, {
            model,
            prompt,
            size: body.size,
            quality: body.quality,
            moderation: body.moderation,
            endpoint
        });
        if (responsesResult) return responsesResult;

        let response;
        try {
            response = await ctx.fetchImpl(endpoint.generationsUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                    ...buildAuthHeaders(config, ctx.key)
                },
                body: JSON.stringify(body),
                signal: request.signal || ctx.signal
            });
        } catch (err) {
            const error = new Error(sanitizeText(`网络请求异常: ${err?.message || err}`, [ctx.key]));
            error.code = 'network_error';
            throw error;
        }

        const payload = await readJsonResponse(response, ctx.key, 'AIHubMix 图像生成');
        const item = Array.isArray(payload?.data) ? payload.data[0] : (payload?.data && typeof payload.data === 'object' ? payload.data : payload);
        const result = await resolveImageItem(item, { ...ctx, signal: request.signal || ctx.signal });
        const fallback = isGptImageModel && String(params.gptApiMode || '').trim().toLowerCase() === 'responses';
        return { ...result, apiMode: fallback ? 'images-fallback' : 'images' };
    }

    const aihubmixDriver = {
        id: 'aihubmix',
        capabilities: {
            id: 'aihubmix',
            label: 'AIHubMix',
            protocol: 'sync',
            async: false,
            sync: true,
            models: true,
            probe: true,
            negativePrompt: true,
            seed: true,
            aspectRatio: true,
            customArtists: true,
            promptOptimization: true,
            imageEdit: true,
            authTypes: AUTH_TYPES.slice(),
            defaultBaseUrl: DEFAULT_BASE_URL,
            legacyBaseUrl: LEGACY_BASE_URL,
            defaultSize: DEFAULT_SIZE,
            sizes: ['auto', '1024x1024', '1024x1536', '1536x1024', '832x1216', '1216x832']
        },
        validate,
        normalizeEndpoint,
        listModels,
        probe,
        generate,
        isGptImageModel
    };

    if (root) {
        root.RPHubImageDrivers = root.RPHubImageDrivers || {};
        root.RPHubImageDrivers['aihubmix'] = aihubmixDriver;
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = aihubmixDriver;
    }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
