// Image provider registry, presets, and lossless migration from legacy image settings.
(function () {
    const IMAGE_PROVIDER_VERSION = 1;
    const IMAGE_PROVIDER_KEYS_STORAGE_KEY = 'rp_hub_image_provider_keys';
    const DEFAULT_PROVIDER_ID = 'sta1n-nai';

    const IMAGE_STYLE_OPTIONS = Object.freeze([
        Object.freeze({ value: 'vertical', label: '韩漫小清新风' }),
        Object.freeze({ value: 'comicDoujin', label: '动漫同人风' }),
        Object.freeze({ value: 'r18', label: '2.5D唯美风' }),
        Object.freeze({ value: 'lolita25d', label: '2.5D唯美风（萝）' }),
        Object.freeze({ value: 'anime', label: '本子里番风' }),
        Object.freeze({ value: 'galgame', label: 'GalGame风' }),
        Object.freeze({ value: 'custom', label: '自定义' })
    ]);

    const IMAGE_MODELS = Object.freeze([
        Object.freeze({ value: 'nai-diffusion-4-5-full', label: 'V4.5 完整版（-1）' }),
        Object.freeze({ value: 'nai-diffusion-5-full', label: 'V5 完整版（-6）' })
    ]);

    const PRESETS = Object.freeze({
        'sta1n-nai': Object.freeze({
            id: 'sta1n-nai',
            name: 'STA1N NAI',
            driver: 'sta1n-nai',
            baseUrl: 'https://nai.sta1n.cn',
            authType: 'token-query',
            supportsBalance: true,
            supportsStyles: true,
            supportsModelsFetch: false,
            defaultModel: 'nai-diffusion-4-5-full',
            defaultStyle: 'vertical',
            defaultSize: '竖图',
            models: IMAGE_MODELS
        }),
        'sta1n-ai': Object.freeze({
            id: 'sta1n-ai',
            name: 'STA1N.AI',
            driver: 'openai-images',
            baseUrl: 'https://cdn.sta1n.cn/v1',
            authType: 'bearer',
            supportsBalance: false,
            supportsStyles: false,
            supportsModelsFetch: true,
            defaultModel: '',
            defaultSize: '竖图'
        }),
        'aihubmix': Object.freeze({
            id: 'aihubmix',
            name: 'AIHubMix',
            driver: 'aihubmix',
            baseUrl: 'https://aihubmix.com/ai/v1',
            fallbackBaseUrl: 'https://aihubmix.com/v1',
            authType: 'bearer',
            supportsBalance: false,
            supportsStyles: false,
            supportsModelsFetch: true,
            defaultModel: '',
            defaultSize: '竖图'
        }),
        'novelai': Object.freeze({
            id: 'novelai',
            name: 'NovelAI 官方',
            driver: 'novelai',
            baseUrl: 'https://image.novelai.net',
            authType: 'bearer',
            supportedAuthTypes: Object.freeze(['bearer']),
            supportsBalance: false,
            supportsStyles: true,
            supportsModelsFetch: false,
            defaultModel: 'nai-diffusion-4-5-full',
            defaultStyle: 'vertical',
            defaultSize: '竖图'
        }),
        'sd-webui': Object.freeze({
            id: 'sd-webui',
            name: 'SD WebUI / Forge',
            driver: 'sd-webui',
            baseUrl: '',
            authType: 'none',
            supportedAuthTypes: Object.freeze(['none', 'bearer', 'api-key', 'basic']),
            supportsBalance: false,
            supportsStyles: true,
            supportsModelsFetch: true,
            defaultModel: '',
            defaultSize: '竖图'
        }),
        'comfyui': Object.freeze({
            id: 'comfyui',
            name: 'ComfyUI 工作流',
            driver: 'comfyui',
            baseUrl: '',
            authType: 'none',
            supportedAuthTypes: Object.freeze(['none', 'bearer', 'api-key', 'basic']),
            supportsBalance: false,
            supportsStyles: false,
            supportsModelsFetch: true,
            defaultModel: '',
            defaultSize: '竖图'
        }),
        'custom': Object.freeze({
            id: 'custom',
            name: '自定义提供商',
            isTemplate: true,
            driver: 'openai-images',
            supportedDrivers: Object.freeze(['openai-images', 'aihubmix', 'sta1n-nai', 'novelai', 'sd-webui', 'comfyui']),
            baseUrl: '',
            authType: 'bearer',
            supportedAuthTypes: Object.freeze(['bearer', 'api-key', 'none']),
            supportsBalance: false,
            supportsStyles: false,
            supportsModelsFetch: true,
            defaultModel: '',
            defaultSize: '竖图'
        })
    });

    const AUTH_TYPE_OPTIONS = Object.freeze([
        Object.freeze({ value: 'bearer', label: 'Bearer Token（Authorization: Bearer）' }),
        Object.freeze({ value: 'api-key', label: 'API Key（X-API-Key）' }),
        Object.freeze({ value: 'basic', label: 'Basic Auth（用户名:密码）' }),
        Object.freeze({ value: 'none', label: '无鉴权（none）' })
    ]);

    const DRIVER_LABELS = Object.freeze({
        'sta1n-nai': Object.freeze({
            label: 'STA1N NAI 协议',
            name: 'STA1N NAI 协议',
            description: 'STA1N NAI 异步任务接口（/api/jobs），支持画风预设、负面词、余额查询与尺寸比例。',
            capabilities: '异步任务 · 画风预设 · 余额查询 · 尺寸比例'
        }),
        'openai-images': Object.freeze({
            label: 'OpenAI 兼容图像协议',
            name: 'OpenAI 兼容图像协议',
            description: '标准 OpenAI Images 兼容接口（/images/generations），使用 Bearer 或 API Key 鉴权。',
            capabilities: '同步/异步图像生成 · 模型列表拉取 · 标准尺寸'
        }),
        'aihubmix': Object.freeze({
            label: 'AIHubMix 图像协议',
            name: 'AIHubMix 图像协议',
            description: 'AIHubMix 图像生成接口，支持主备 Base URL 切换与模型列表拉取。',
            capabilities: 'AIHubMix 图像接口 · 主备线路 · 模型列表拉取'
        }),
        'novelai': Object.freeze({
            label: 'NovelAI 官方直连协议',
            name: 'NovelAI 官方直连协议',
            description: '直连 NovelAI 官方图像接口（/ai/generate-image），支持 V3/V4/V4.5 模型、负面词与画风预设，无需中转。',
            capabilities: '官方直连 · V3/V4/V4.5 · 负面词 · 画风预设'
        }),
        'sd-webui': Object.freeze({
            label: 'SD WebUI / Forge 协议',
            name: 'SD WebUI / Forge 协议',
            description: '连接本地或远程 Stable Diffusion WebUI / Forge（/sdapi/v1/txt2img），支持多种鉴权方式与模型列表拉取。',
            capabilities: 'txt2img 直连 · 模型/采样器列表 · 四种鉴权'
        }),
        'comfyui': Object.freeze({
            label: 'ComfyUI 工作流协议',
            name: 'ComfyUI 工作流协议',
            description: '连接本地或远程 ComfyUI（/prompt + /history + /view），支持纯 JSON API 工作流校验与节点映射。',
            capabilities: '异步工作流 · 节点映射 · 模型列表拉取'
        })
    });

    const SENSITIVE_QUERY_KEYS = new Set([
        'token', 'apikey', 'api_key', 'api-key', 'x-api-key', 'key', 'authorization',
        'access_token', 'access-token', 'auth', 'secret', 'password',
        'sign', 'signature', 'credential'
    ]);

    const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

    const normalizeBaseUrl = (url) => String(url ?? '').trim().replace(/\/+$/, '');

    const redactUrl = (value, secrets = []) => {
        let text = String(value ?? '');
        const redactParams = params => {
            let changed = false;
            for (const key of [...params.keys()]) {
                if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
                    params.set(key, '***');
                    changed = true;
                }
            }
            return changed;
        };
        try {
            const parsed = new URL(text);
            if (redactParams(parsed.searchParams)) text = parsed.href;
        } catch {
            // Not an absolute URL; fall back to query-string matching below.
        }
        text = text.replace(/([?&](?:token|apiKey|api_key|key|authorization)=)[^&#\s]*/gi, '$1***');
        for (const secret of secrets) {
            const s = String(secret ?? '').trim();
            if (s && s.length >= 4) text = text.split(s).join('***');
        }
        return text;
    };

    const redactSecret = (text, secrets = []) => {
        if (text === null || text === undefined) return '';
        let out = String(text);
        out = out.replace(/(authorization\s*[:=]\s*(?:bearer\s+)?)[^\s,;"']+/gi, '$1***');
        out = out.replace(/\bbearer\s+[A-Za-z0-9._~+/=-]{4,}/gi, 'Bearer ***');
        return redactUrl(out, Array.isArray(secrets) ? secrets : [secrets]);
    };

    const AUTO_SIZE_DRIVERS = new Set(['openai-images', 'aihubmix']);

    const EXPLICIT_SIZE_RE = /^(\d+)\s*[x×*]\s*(\d+)$/i;

    const isExplicitDimensionsSize = (size) => {
        if (size && typeof size === 'object' && !Array.isArray(size)) {
            const w = Number(size.width);
            const h = Number(size.height);
            return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0;
        }
        if (typeof size === 'string') {
            const m = size.trim().match(EXPLICIT_SIZE_RE);
            return Boolean(m && Number(m[1]) > 0 && Number(m[2]) > 0);
        }
        return false;
    };

    const normalizeSize = (size, driver) => {
        if (size === '横图' || size === '方图' || size === '竖图') return size;
        if (isExplicitDimensionsSize(size)) {
            if (typeof size === 'string') {
                const m = size.trim().match(EXPLICIT_SIZE_RE);
                return `${Number(m[1])}x${Number(m[2])}`;
            }
            return { width: Math.round(Number(size.width)), height: Math.round(Number(size.height)) };
        }
        const text = String(size || '').trim();
        if (text.toLowerCase() === 'auto') {
            if (!driver || AUTO_SIZE_DRIVERS.has(String(driver))) return 'auto';
            return '竖图';
        }
        return text.includes('横') ? '横图' : text.includes('方') ? '方图' : '竖图';
    };

    const clampImageCount = value => Math.min(8, Math.max(2, Math.round(Number(value) || 2)));

    const createDefaultProviderConfig = (providerId, overrides = {}) => {
        const preset = PRESETS[providerId];
        const isCustomInstance = providerId !== 'custom' && String(providerId || '').startsWith('custom-');
        const base = preset ? { ...preset } : isCustomInstance
            ? { ...PRESETS.custom, id: providerId, name: '自定义提供商', isTemplate: undefined }
            : { ...PRESETS.custom, id: providerId || 'custom' };
        delete base.isTemplate;
        if (!preset) base.models = undefined;
        const merged = {
            ...base,
            ...overrides,
            id: providerId || overrides.id || base.id
        };
        merged.baseUrl = normalizeBaseUrl(merged.baseUrl);
        if (merged.fallbackBaseUrl !== undefined) merged.fallbackBaseUrl = normalizeBaseUrl(merged.fallbackBaseUrl);
        merged.defaultSize = normalizeSize(merged.defaultSize || '竖图', merged.driver);
        // Persist runtime config fields used by drivers alongside preset metadata.
        merged.model = overrides.model !== undefined ? overrides.model : (merged.model ?? merged.defaultModel ?? '');
        merged.style = overrides.style !== undefined ? overrides.style : (merged.style ?? merged.defaultStyle ?? 'vertical');
        merged.size = normalizeSize(overrides.size !== undefined ? overrides.size : (merged.size ?? merged.defaultSize ?? '竖图'), merged.driver);
        merged.customImageArtists = overrides.customImageArtists !== undefined
            ? String(overrides.customImageArtists ?? '')
            : String(merged.customImageArtists ?? '');
        merged.params = isPlainObject(merged.params) ? { ...merged.params } : {};
        return merged;
    };

    const createCustomProviderId = () => {
        const uuid = globalThis.crypto?.randomUUID?.()
            || 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
                const r = Math.floor(Math.random() * 16);
                return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
            });
        return `custom-${uuid}`;
    };

    const createDefaultSettingsFragment = () => ({
        imageProviderVersion: IMAGE_PROVIDER_VERSION,
        imageProviderId: DEFAULT_PROVIDER_ID,
        imageProviders: {
            [DEFAULT_PROVIDER_ID]: createDefaultProviderConfig(DEFAULT_PROVIDER_ID)
        },
        imageGenCount: 2
    });

    const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

    const LEGACY_STA1N_AI_BASE_URLS = new Set(['https://sta1n.ai/v1']);
    const LEGACY_STA1N_AI_ORIGINS = new Set(['https://sta1n.ai']);

    const migrateLegacySta1nEndpointOverride = (params, targetBaseUrl) => {
        if (!isPlainObject(params) || typeof params.endpointOverride !== 'string') return params;
        const raw = params.endpointOverride.trim();
        if (!raw) return params;
        try {
            const parsed = new URL(raw);
            if (!LEGACY_STA1N_AI_ORIGINS.has(parsed.origin.toLowerCase())) return params;
            const targetOrigin = new URL(targetBaseUrl).origin;
            return {
                ...params,
                endpointOverride: `${targetOrigin}${parsed.pathname}${parsed.search}${parsed.hash}`
            };
        } catch (_) {
            return params;
        }
    };

    // Merge missing preset defaults into an existing per-provider config without dropping unknown fields.
    const mergeProviderConfig = (id, existing) => {
        const source = isPlainObject(existing) ? existing : {};
        const presetId = PRESETS[id] ? id : (PRESETS[source.driver] ? source.driver : 'custom');
        const defaults = createDefaultProviderConfig(id, presetId === 'custom' && !PRESETS[id]
            ? { driver: source.driver || PRESETS.custom.driver }
            : {});
        const merged = { ...defaults, ...source, id };
        // Fill in defaults that were explicitly undefined on the source.
        for (const key of Object.keys(defaults)) {
            if (merged[key] === undefined) merged[key] = defaults[key];
        }
        merged.baseUrl = normalizeBaseUrl(merged.baseUrl);
        if (id === 'sta1n-ai' && LEGACY_STA1N_AI_BASE_URLS.has(merged.baseUrl.toLowerCase())) {
            merged.baseUrl = defaults.baseUrl;
            merged.params = migrateLegacySta1nEndpointOverride(merged.params, defaults.baseUrl);
        }
        merged.size = normalizeSize(merged.size || merged.defaultSize, merged.driver);
        merged.defaultSize = normalizeSize(merged.defaultSize || '竖图', merged.driver);
        if (merged.model === undefined || merged.model === null) merged.model = defaults.model ?? '';
        if (merged.style === undefined || merged.style === null) merged.style = defaults.style ?? 'vertical';
        if (merged.customImageArtists === undefined) merged.customImageArtists = '';
        merged.params = isPlainObject(merged.params) ? { ...merged.params } : {};
        return merged;
    };

    const isNaiPresetStyleProviderSlot = (id, slot) => {
        if (!isPlainObject(slot)) return false;
        if (id === 'novelai' || id === 'sd-webui') return true;
        const driver = String(slot.driver || '');
        return driver === 'novelai' || driver === 'sd-webui';
    };

    // Preserve custom artists for existing NovelAI / SD WebUI slots that never had an explicit
    // style preset choice: their legacy default 'vertical' would otherwise hide the custom string.
    const migrateLegacyStylePresetForCustomArtists = (id, slot, alreadyVersioned) => {
        if (!isPlainObject(slot)) return;
        if (!isNaiPresetStyleProviderSlot(id, slot)) return;
        if (slot.stylePresetExplicit === true) return;
        if (!String(slot.customImageArtists ?? '').trim()) return;
        const style = slot.style;
        if (style === undefined || style === null || style === '' || style === 'vertical') {
            slot.style = 'custom';
        }
    };

    const resolveImageSlotCustomArtists = (providerId, slot = {}, legacyArtists = '') => {
        const hasSlotValue = slot && slot.customImageArtists !== undefined && slot.customImageArtists !== null;
        const slotValue = hasSlotValue ? String(slot.customImageArtists) : undefined;
        if (providerId === DEFAULT_PROVIDER_ID) {
            return slotValue !== undefined ? slotValue : String(legacyArtists ?? '');
        }
        return slotValue !== undefined ? slotValue : '';
    };

    const buildSta1nSlotFromLegacy = (settings, currentSlot) => {
        const slot = isPlainObject(currentSlot) ? { ...currentSlot } : {};
        if (settings.imageModel !== undefined && settings.imageModel !== '') slot.model = settings.imageModel;
        if (settings.imageStyle !== undefined && settings.imageStyle !== '') slot.style = settings.imageStyle;
        if (settings.customImageArtists !== undefined) slot.customImageArtists = String(settings.customImageArtists ?? '');
        if (settings.imageSize !== undefined && settings.imageSize !== '') slot.size = normalizeSize(settings.imageSize);
        return mergeProviderConfig(DEFAULT_PROVIDER_ID, slot);
    };

    const migrateLegacyImageSettings = (settings, existingKeys = {}) => {
        const source = isPlainObject(settings) ? settings : {};
        const safeExistingKeys = isPlainObject(existingKeys) ? existingKeys : {};
        const keys = { ...safeExistingKeys };
        const alreadyVersioned = Number(source.imageProviderVersion) >= IMAGE_PROVIDER_VERSION;
        const imageProviders = {};

        if (alreadyVersioned) {
            const sourceProviders = isPlainObject(source.imageProviders) ? source.imageProviders : {};
            for (const [id, cfg] of Object.entries(sourceProviders)) {
                imageProviders[id] = mergeProviderConfig(id, cfg);
            }
            if (!imageProviders[DEFAULT_PROVIDER_ID]) {
                imageProviders[DEFAULT_PROVIDER_ID] = createDefaultProviderConfig(DEFAULT_PROVIDER_ID);
            }
        } else {
            // Include any other non-secret fields already stored on legacy imageProviders if present.
            if (isPlainObject(source.imageProviders)) {
                for (const [id, cfg] of Object.entries(source.imageProviders)) {
                    imageProviders[id] = mergeProviderConfig(id, cfg);
                }
            }
            imageProviders[DEFAULT_PROVIDER_ID] = buildSta1nSlotFromLegacy(source, imageProviders[DEFAULT_PROVIDER_ID]);
        }

        for (const [id, slot] of Object.entries(imageProviders)) {
            migrateLegacyStylePresetForCustomArtists(id, slot, alreadyVersioned);
        }

        // Legacy plaintext imageGenKey moves into the isolated keys map (never clobber a newer non-empty key).
        const legacyKey = typeof source.imageGenKey === 'string' ? source.imageGenKey : '';
        const hadLegacyKeyField = hasOwn(source, 'imageGenKey');
        if (!keys[DEFAULT_PROVIDER_ID] && legacyKey) {
            keys[DEFAULT_PROVIDER_ID] = legacyKey;
        } else if (!hasOwn(keys, DEFAULT_PROVIDER_ID)) {
            keys[DEFAULT_PROVIDER_ID] = '';
        }

        const imageProviderId = alreadyVersioned && source.imageProviderId
            ? source.imageProviderId
            : (source.imageProviderId || DEFAULT_PROVIDER_ID);
        const imageGenCount = source.imageGenCount !== undefined
            ? clampImageCount(source.imageGenCount)
            : 2;

        const settingsPatch = {
            imageProviderVersion: IMAGE_PROVIDER_VERSION,
            imageProviderId,
            imageProviders,
            imageGenCount
        };
        if (!alreadyVersioned && hadLegacyKeyField) settingsPatch.imageGenKey = '';

        const migrated = !alreadyVersioned;
        return {
            settingsPatch,
            keys,
            migrated,
            removeLegacyKey: Boolean(!alreadyVersioned ? hadLegacyKeyField : legacyKey)
        };
    };

    const migrateLegacyBackupPreferences = (rawSettings) => {
        const source = isPlainObject(rawSettings) ? rawSettings : {};
        // If a newer backup already carries imageProviders, keep provider preferences (but strip any embedded secrets).
        const prefs = {
            imageModel: source.imageModel,
            imageStyle: source.imageStyle,
            customImageArtists: source.customImageArtists,
            imageSize: source.imageSize
        };
        const slot = buildSta1nSlotFromLegacy(prefs, undefined);
        const patch = {
            imageProviderVersion: IMAGE_PROVIDER_VERSION,
            imageProviderId: DEFAULT_PROVIDER_ID,
            imageProviders: {
                [DEFAULT_PROVIDER_ID]: slot
            }
        };
        if (source.imageGenCount !== undefined) patch.imageGenCount = clampImageCount(source.imageGenCount);
        else patch.imageGenCount = 2;
        return patch;
    };

    const stripSecretParamsFromUrl = (url) => {
        const raw = String(url ?? '');
        if (!raw) return '';
        try {
            const parsed = new URL(raw, 'https://rphub.invalid');
            let changed = false;
            for (const key of [...parsed.searchParams.keys()]) {
                if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
                    parsed.searchParams.delete(key);
                    changed = true;
                }
            }
            if (!changed) return raw;
            if (/^https?:\/\//i.test(raw)) return parsed.href;
            return `${parsed.pathname}${parsed.search}${parsed.hash}`;
        } catch {
            return raw.replace(/([?&])(?:token|apiKey|api_key|authorization)=[^&#]*&?/gi, '$1').replace(/[?&]$/, '');
        }
    };

    const sanitizeImageRecord = (record) => {
        if (!isPlainObject(record)) return record;
        const copy = { ...record };
        if (typeof copy.imageUrl === 'string') copy.imageUrl = stripSecretParamsFromUrl(copy.imageUrl);
        for (const field of ['token', 'apiKey', 'authorization']) {
            if (hasOwn(copy, field)) delete copy[field];
        }
        return copy;
    };

    // Resolve the request origin from a provider config (or URL string). Returns '' when unknown.
    const getResolvedRequestOrigin = (config) => {
        const raw = typeof config === 'string'
            ? config
            : (config?.baseUrl ?? config?.apiUrl ?? '');
        const text = String(raw ?? '').trim();
        if (!text) return '';
        try {
            return new URL(text).origin;
        } catch {
            return '';
        }
    };

    const isValidHttpBaseUrl = (parsed) => Boolean(parsed)
        && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
        && !parsed.username && !parsed.password && !parsed.search && !parsed.hash;

    // Resolve and validate endpointOverride against the original baseUrl before stripping
    // credentials, so protocol-relative (//evil.com) or absolute cross-origin URLs cannot
    // have their host silently removed and pass a later origin check.
    const sanitizeEndpointOverride = (endpoint, baseUrl) => {
        const raw = String(endpoint ?? '').trim();
        if (!raw) return '';
        if (/[\\\u0000-\u001f]/.test(raw)) throw new Error('无效的 endpointOverride');

        let base = null;
        if (baseUrl !== undefined && baseUrl !== null && String(baseUrl).trim() !== '') {
            try {
                base = new URL(String(baseUrl).trim());
            } catch {
                throw new Error('无效的 Base URL');
            }
            if (!isValidHttpBaseUrl(base)) {
                throw new Error('Base URL 仅支持 http/https 且不能包含用户信息、查询串或片段');
            }
        }

        let parsed;
        try {
            parsed = new URL(raw, base ? `${base.origin}${base.pathname.replace(/\/+$/, '')}/` : 'https://rphub.invalid');
        } catch {
            throw new Error('无效的 endpointOverride');
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('endpointOverride 仅支持 http/https 协议');
        }
        if (base && parsed.origin !== base.origin) {
            throw new Error('endpointOverride 与 Base URL 不同源，已拒绝跨源请求以保护凭据');
        }
        parsed.username = '';
        parsed.password = '';
        parsed.hash = '';
        for (const key of [...parsed.searchParams.keys()]) {
            if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) parsed.searchParams.delete(key);
        }
        if (/^https?:\/\//i.test(raw)) return parsed.href;
        // Relative and same-origin protocol-relative inputs stay path-relative.
        return `${parsed.pathname}${parsed.search}`;
    };

    const resolveValidatedEndpoint = (baseUrl, endpointOverride, defaultPath = '') => {
        let base;
        try {
            base = new URL(String(baseUrl ?? '').trim());
        } catch {
            throw new Error('未配置有效 Base URL');
        }
        if (!isValidHttpBaseUrl(base)) {
            throw new Error('Base URL 仅支持 http/https 且不能包含用户信息、查询串或片段');
        }
        const cleanBase = `${base.origin}${base.pathname.replace(/\/+$/, '')}`;
        const rawOverride = String(endpointOverride ?? '').trim();
        if (!rawOverride) return `${cleanBase}${defaultPath}`;
        const clean = sanitizeEndpointOverride(rawOverride, cleanBase);
        const resolved = new URL(clean, `${cleanBase}/`);
        if (resolved.origin !== base.origin) {
            throw new Error('endpointOverride 与 Base URL 不同源，已拒绝跨源请求以保护凭据');
        }
        return resolved.href;
    };

    const V5_UNSUPPORTED_IMAGE_STYLES = Object.freeze(['r18', 'lolita25d', 'anime']);
    const NAI_STYLE_ALIASES = Object.freeze({ default: 'vertical', hentai: 'r18' });
    const FALLBACK_NAI_STYLE_ARTISTS = Object.freeze({
        vertical: 'masterpiece, best quality,[[[artist:dishwasher1910]]], {{yd_(orange_maru)}}, [artist:ciloranko], [artist:sho_(sho_lwlw)], [ningen mame], soft lighting,year 2024'
    });
    const NATURAL_STYLE_PRESETS = Object.freeze([
        Object.freeze({
            id: 'clean-manhwa',
            label: '清新韩漫',
            prompt: 'Clean Korean manhwa illustration, crisp line art, soft pastel cel shading, expressive luminous eyes, gentle ambient lighting, high detail'
        }),
        Object.freeze({
            id: 'modern-anime',
            label: '日系动漫',
            prompt: 'Modern Japanese anime illustration, official key visual quality, soft cel shading, natural skin tones, smooth color transitions, detailed scenic background'
        }),
        Object.freeze({
            id: 'galgame-cg',
            label: 'GalGame 立绘',
            prompt: 'Visual novel galgame CG illustration, delicate anime facial features, glossy hair highlights, polished digital painting, atmospheric depth, soft bloom'
        }),
        Object.freeze({
            id: 'semi-realistic',
            label: '2.5D 唯美厚涂',
            prompt: 'Semi-realistic 2.5D digital painting, refined anime face with realistic lighting and skin texture, painterly brushwork, shallow depth of field, soft glow'
        }),
        Object.freeze({
            id: 'watercolor',
            label: '水彩手绘',
            prompt: 'Soft watercolor illustration, delicate hand-drawn ink outlines, gentle color washes, warm paper texture, dreamy soft lighting'
        }),
        Object.freeze({
            id: 'cinematic-photo',
            label: '电影写实',
            prompt: 'Cinematic photorealistic scene, natural dramatic lighting, shallow depth of field, filmic color grading, realistic textures, subtle bokeh'
        })
    ]);

    const normalizeNaiStyleKey = (styleKey, model = '') => {
        const raw = String(styleKey || '').trim();
        const aliased = NAI_STYLE_ALIASES[raw] || raw;
        if (!aliased) return 'vertical';
        if (String(model || '').includes('nai-diffusion-5') && V5_UNSUPPORTED_IMAGE_STYLES.includes(aliased)) {
            return 'vertical';
        }
        return aliased;
    };

    const resolveNaiStyleArtists = (styleKey, customArtists = '', model = '') => {
        const normalized = normalizeNaiStyleKey(styleKey, model);
        if (normalized === 'custom') return String(customArtists || '').trim();
        const builtin = (typeof window !== 'undefined' && window.RPHubBuiltinContent?.imageStyleArtists)
            || (typeof globalThis !== 'undefined' && globalThis.RPHubBuiltinContent?.imageStyleArtists)
            || FALLBACK_NAI_STYLE_ARTISTS;
        if (Object.prototype.hasOwnProperty.call(builtin, normalized)) {
            return String(builtin[normalized] || '').trim();
        }
        return String(builtin.vertical || FALLBACK_NAI_STYLE_ARTISTS.vertical).trim();
    };

    // Convert NovelAI `weight::text::` numeric weighting syntax into SD WebUI `(text:weight)`.
    // Supports nested weights and leaves regular tags and user-written SD `(text:1.2)` syntax untouched.
    const convertNaiWeightsToSd = (input) => {
        const source = String(input || '');
        if (!source.trim()) return '';

        const formatWeight = weight => String(Number(weight.toFixed(2)));
        const findWeightOpener = (closeIdx, minIndex) => {
            if (closeIdx <= minIndex) return null;
            // A weight opener must be immediately followed by actual prompt content.
            // Whitespace, list separators, sentence punctuation, or end-of-text means this `::`
            // is the closing delimiter for an already-open weight (e.g. `1.3::inner 2024:: tail::`).
            const nextChar = source[closeIdx + 2];
            if (!nextChar || /[\s,.;!?)\]}]/.test(nextChar)) return null;
            let start = closeIdx;
            while (start > minIndex && /[0-9.]/.test(source[start - 1])) start -= 1;
            if (start === closeIdx) return null;
            if (start > minIndex && source[start - 1] === '-') start -= 1;
            const raw = source.slice(start, closeIdx);
            if (!/^-?\d+(?:\.\d+)?$/.test(raw)) return null;
            return { start, weight: Number(raw) };
        };

        const parseSegment = (start, depth) => {
            let out = '';
            let pos = start;
            while (pos < source.length) {
                const closeIdx = source.indexOf('::', pos);
                if (closeIdx === -1) {
                    out += source.slice(pos);
                    return { text: out, end: source.length, closed: false };
                }
                const opener = depth < 64 ? findWeightOpener(closeIdx, pos) : null;
                if (opener) {
                    const inner = parseSegment(closeIdx + 2, depth + 1);
                    if (inner.closed) {
                        out += source.slice(pos, opener.start);
                        const innerText = inner.text.trim();
                        // Non-positive NAI weights are dropped from the positive prompt.
                        if (innerText && Number.isFinite(opener.weight) && opener.weight > 0) {
                            out += `(${innerText}:${formatWeight(opener.weight)})`;
                        }
                        pos = inner.end;
                        continue;
                    }
                    if (depth > 0) {
                        out += source.slice(pos, closeIdx);
                        return { text: out, end: closeIdx + 2, closed: true };
                    }
                    out += source.slice(pos, closeIdx + 2);
                    pos = closeIdx + 2;
                    continue;
                }
                if (depth > 0) {
                    out += source.slice(pos, closeIdx);
                    return { text: out, end: closeIdx + 2, closed: true };
                }
                out += source.slice(pos, closeIdx + 2);
                pos = closeIdx + 2;
            }
            return { text: out, end: source.length, closed: false };
        };

        return parseSegment(0, 0).text
            .replace(/\s+,/g, ',')
            .replace(/,\s*,+/g, ', ')
            .replace(/^\s*,\s*|\s*,\s*$/g, '')
            .replace(/[ \t]{2,}/g, ' ')
            .trim();
    };

    const resolveSizeToDimensions = (size) => {
        const normalized = normalizeSize(size);
        if (normalized === '横图') {
            return { width: 1216, height: 832, ratio: '1216 / 832', openaiSize: '1536x1024', aspectRatio: '3:2' };
        }
        if (normalized === '方图') {
            return { width: 1024, height: 1024, ratio: '1', openaiSize: '1024x1024', aspectRatio: '1:1' };
        }
        return { width: 832, height: 1216, ratio: '832 / 1216', openaiSize: '1024x1536', aspectRatio: '2:3' };
    };

    const LEGACY_STA1N_NAI_DEFAULT_ORIGIN = 'https://nai.sta1n.cn';

    const getLegacySta1nOrigin = (baseUrl = '') => {
        const candidate = String(baseUrl || '').trim();
        if (!candidate) return LEGACY_STA1N_NAI_DEFAULT_ORIGIN;
        try {
            const parsed = new URL(candidate);
            if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return '';
            const origin = parsed.origin.toLowerCase();
            // Bind automatic recovery strictly to the canonical HTTPS origin.
            return origin === LEGACY_STA1N_NAI_DEFAULT_ORIGIN ? origin : '';
        } catch (_) {
            return '';
        }
    };

    const decodeQueryParamName = (rawName) => {
        const spaced = String(rawName || '').replace(/\+/g, ' ');
        try { return decodeURIComponent(spaced); } catch (_) { return spaced; }
    };

    const getQueryParamName = (part) => {
        const eqIdx = part.indexOf('=');
        const rawName = eqIdx === -1 ? part : part.slice(0, eqIdx);
        return decodeQueryParamName(rawName).toLowerCase();
    };

    const hasLegacyTokenParam = (rawQuery) => {
        const query = String(rawQuery || '').replace(/^\?/, '');
        for (const part of query.split('&')) {
            if (!part) continue;
            if (getQueryParamName(part) === 'token') return true;
        }
        return false;
    };

    const isLegacySta1nGenerateUrl = (value, baseUrl = '') => {
        if (typeof value !== 'string') return false;
        const trimmed = value.trim();
        if (!trimmed || /^data:/i.test(trimmed)) return false;
        try {
            const parsed = new URL(trimmed);
            if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
            const targetOrigin = getLegacySta1nOrigin(baseUrl);
            if (!targetOrigin || parsed.origin.toLowerCase() !== targetOrigin) return false;
            const pathname = parsed.pathname.replace(/\/+$/, '').toLowerCase();
            if (pathname !== '/generate') return false;
            const hashIdx = trimmed.indexOf('#');
            const withoutHash = hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx);
            const queryIdx = withoutHash.indexOf('?');
            const rawQuery = queryIdx === -1 ? '' : withoutHash.slice(queryIdx + 1);
            return hasLegacyTokenParam(rawQuery) || parsed.searchParams.has('tag');
        } catch (_) {
            return false;
        }
    };

    const rewriteLegacySta1nGenerateToken = (value, token, baseUrl = '') => {
        const cleanToken = String(token || '').trim();
        if (!cleanToken || !isLegacySta1nGenerateUrl(value, baseUrl)) return '';
        const trimmed = String(value).trim();
        const encodedToken = encodeURIComponent(cleanToken);
        const hashIdx = trimmed.indexOf('#');
        const withoutHash = hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx);
        const queryIdx = withoutHash.indexOf('?');
        if (queryIdx === -1) return '';
        const base = withoutHash.slice(0, queryIdx);
        const query = withoutHash.slice(queryIdx + 1);
        let inserted = false;
        const nextParts = [];
        for (const part of query.split('&')) {
            if (!part) continue;
            if (getQueryParamName(part) === 'token') {
                if (!inserted) {
                    nextParts.push(`token=${encodedToken}`);
                    inserted = true;
                }
                continue;
            }
            nextParts.push(part);
        }
        if (!inserted) nextParts.push(`token=${encodedToken}`);
        return `${base}?${nextParts.join('&')}`;
    };

    const detectRasterImageMime = (input, contentType = '') => {
        const lowerType = String(contentType || '').toLowerCase().split(';')[0].trim();
        if (lowerType && (lowerType.includes('svg') || lowerType.includes('xml') || lowerType.includes('html')
            || lowerType.startsWith('text/') || lowerType.includes('json'))) {
            return '';
        }
        const bytes = input instanceof Uint8Array
            ? input
            : (input instanceof ArrayBuffer ? new Uint8Array(input) : null);
        if (!bytes || bytes.length < 12) return '';
        // PNG: signature + complete IEND chunk tail (prevents truncated PNG headers from passing).
        if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47
            && bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A) {
            if (bytes.length < 24) return '';
            const n = bytes.length;
            const hasIend = bytes[n - 8] === 0x49 && bytes[n - 7] === 0x45 && bytes[n - 6] === 0x4E && bytes[n - 5] === 0x44
                && bytes[n - 12] === 0x00 && bytes[n - 11] === 0x00 && bytes[n - 10] === 0x00 && bytes[n - 9] === 0x00;
            return hasIend ? 'image/png' : '';
        }
        // JPEG: FF D8 FF ... FF D9
        if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
            const n = bytes.length;
            return (bytes[n - 2] === 0xFF && bytes[n - 1] === 0xD9) ? 'image/jpeg' : '';
        }
        // GIF: GIF87a / GIF89a ... 0x3B
        if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
            && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
            return bytes[bytes.length - 1] === 0x3B ? 'image/gif' : '';
        }
        // WebP: RIFF....WEBP
        if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
            && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
            const riffSize = (bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24)) >>> 0;
            return bytes.length >= riffSize + 8 ? 'image/webp' : '';
        }
        return '';
    };

    const IMAGE_MODEL_ID_RE = /(?:^|[-_/.:])(?:gpt[-_.a-z0-9]*image|chatgpt[-_]?image|dall[-_]?e|imagen|flux|kontext|sdxl|sd3|sd[-_][a-z0-9]+|stable[-_]?diffusion|stable[-_]?image|kolors|midjourney|ideogram|recraft|hidream|qwen[-_]?image|z[-_]?image|seedream|jimeng|kling[-_]?image|wanx|cogview|playground|grok[-_.a-z0-9]*image|gemini[-_.a-z0-9]*image|nano[-_]?banana|novelai|nai[-_]?diffusion|illustrious|pony|noobai|animagine|aura[-_]?flow|lumina|chroma|hunyuan[-_]?image|step[-_]?image|omnigen|bria|reve|photon|riverflow|aurora|text[-_]?to[-_]?image|txt2img|img2img|t2i|i2i|image[-_]?gen(?:eration)?)(?:[-_/.:]|$|\d)/i;
    const NON_IMAGE_MODEL_ID_RE = /(?:^|[-_/.:])(?:embedding|embeddings|embed|rerank|reranker|whisper|tts|transcribe|transcription|realtime|audio|speech|video|moderation|search|deep[-_]?research|flux[-_]?general[-_](?:en|multi))(?:[-_/.:]|$|\d)/i;

    const isLikelyImageModelId = (modelId) => {
        const id = String(modelId || '').trim();
        if (!id) return false;
        if (NON_IMAGE_MODEL_ID_RE.test(id)) return false;
        return IMAGE_MODEL_ID_RE.test(id);
    };

    const filterImageModelIds = (models) => {
        if (!Array.isArray(models)) return [];
        return models
            .map(item => String(item || '').trim())
            .filter(id => id && isLikelyImageModelId(id));
    };

    const api = {
        IMAGE_PROVIDER_VERSION,
        IMAGE_PROVIDER_KEYS_STORAGE_KEY,
        DEFAULT_PROVIDER_ID,
        PRESETS,
        DRIVER_LABELS,
        IMAGE_STYLE_OPTIONS,
        AUTH_TYPE_OPTIONS,
        V5_UNSUPPORTED_IMAGE_STYLES,
        NATURAL_STYLE_PRESETS,
        normalizeBaseUrl,
        normalizeSize,
        redactSecret,
        createDefaultProviderConfig,
        createCustomProviderId,
        createDefaultSettingsFragment,
        migrateLegacyImageSettings,
        migrateLegacyBackupPreferences,
        resolveImageSlotCustomArtists,
        sanitizeImageRecord,
        resolveSizeToDimensions,
        normalizeNaiStyleKey,
        resolveNaiStyleArtists,
        convertNaiWeightsToSd,
        getResolvedRequestOrigin,
        sanitizeEndpointOverride,
        resolveValidatedEndpoint,
        isLegacySta1nGenerateUrl,
        rewriteLegacySta1nGenerateToken,
        detectRasterImageMime,
        isLikelyImageModelId,
        filterImageModelIds
    };

    if (typeof window !== 'undefined') window.RPHubImageProviders = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
