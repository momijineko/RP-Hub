// STA1N NAI image driver — preserves the original /api/jobs behavior and payload byte-for-byte.
(function () {
    const DEFAULT_BASE_URL = 'https://nai.sta1n.cn';

    const DEFAULT_NEGATIVE_PROMPT = '{{{{bad anatomy}}}},{bad feet},bad hands,{{{bad proportions}}},{blurry},cloned face,cropped,{{{deformed}}},{{{disfigured}}},error,{{{extra arms}}},{extra digit},{{{extra legs}}},extra limbs,{{extra limbs}},{fewer digits},{{{fused fingers}}},gross proportions,ink eyes,ink hair,jpeg artifacts,{{{{long neck}}}},low quality,{malformed limbs},{{missing arms}},{missing fingers}},{{missing legs}},{{{more than 2 nipples}}},mutated hands,{{{mutation}}},normal quality,owres,{{poorly drawn face}},{{poorly drawn hands}},reen eyes,signature,text,{{too many fingers}},{{{ugly}}},username,uta,watermark,worst quality,{{{more than 2 legs}}},awkward hand sign,weird hand gesture,contorted hand,unnatural finger pose,deformed hand gesture,{shaka},{hang loose},{{rock on}},{shaka sign}';

    // Exact negative string embedded in the legacy workshop /generate URL (kept verbatim for compatibility).
    const LEGACY_GENERATE_NEGATIVE = '{{{{bad anatomy}}}},{bad feet},bad hands,{{{bad proportions}}},{blurry},cloned face,cropped,{{{deformed}}},{{{disfigured}}},error,{{{extra arms}}},{extra digit},{{{extra legs}}},extra limbs,{{extra limbs}},{fewer digits},{{{fused fingers}}},gross proportions,ink eyes,ink hair,jpeg artifacts,{{{{long neck}}}},low quality,{malformed limbs},{{missing arms}},{missing fingers},{{missing legs}},{{{more than 2 nipples}}},mutated hands,{{{mutation}}},normal quality,owres,{{poorly drawn face}},{{poorly drawn hands}},reen eyes,signature,text,{{too many fingers}},{{{ugly}}},username,uta,watermark,worst quality,{{{more than 2 legs}}},awkward hand sign,weird hand gesture,contorted hand,unnatural finger pose,deformed hand gesture{shaka},{hang loose},{{rock on}},{shaka sign}';

    const V5_UNSUPPORTED_STYLES = Object.freeze(['r18', 'lolita25d', 'anime']);

    const DEFAULT_PARAMS = Object.freeze({
        steps: '40',
        scale: '6',
        cfg: '0',
        sampler: 'k_dpmpp_2m_sde',
        noise_schedule: 'karras'
    });

    const FALLBACK_ARTISTS = {
        vertical: 'masterpiece, best quality,[[[artist:dishwasher1910]]], {{yd_(orange_maru)}}, [artist:ciloranko], [artist:sho_(sho_lwlw)], [ningen mame], soft lighting,year 2024'
    };

    const BUILTIN_PROVIDER_IDS = new Set(['sta1n-nai', 'sta1n-ai', 'aihubmix']);

    const getRawBaseUrlCandidate = (source = {}, config = {}) => {
        if (source.baseUrl !== undefined) return source.baseUrl;
        if (config.baseUrl !== undefined) return config.baseUrl;
        return undefined;
    };

    const getBaseUrl = (context = {}, config = context.config || {}) => {
        const explicit = getRawBaseUrlCandidate(context, config);
        const providerId = context.providerId || config.providerId || config.id || '';
        const driverId = context.driverId || config.driver || config.driverId || '';
        const isCustomInstance = String(providerId).startsWith('custom-') || config.isCustom === true;
        const isBuiltinPreset = BUILTIN_PROVIDER_IDS.has(providerId)
            || (!providerId && (config.providerId === undefined || config.providerId === ''))
            || driverId === 'sta1n-nai' && !isCustomInstance && !providerId;
        if (explicit !== undefined) {
            const normalized = String(explicit ?? '').trim().replace(/\/+$/, '');
            if (normalized) return normalized;
            throw new Error('未配置有效 Base URL');
        }
        if (isCustomInstance || providerId === 'custom' || (!isBuiltinPreset && providerId && !BUILTIN_PROVIDER_IDS.has(providerId))) {
            throw new Error('未配置有效 Base URL');
        }
        return DEFAULT_BASE_URL;
    };

    const getToken = (request, context = {}) => String(
        request?.token ?? request?.key ?? context.key ?? context.token ?? context.config?.token ?? ''
    ).trim();

    const getFetch = context => context?.fetchImpl || globalThis.fetch;

    const STYLE_KEYS = new Set(['vertical', 'comicDoujin', 'r18', 'lolita25d', 'anime', 'galgame', 'custom', 'default', 'hentai']);

    const resolveArtists = (request = {}, context = {}) => {
        const config = context.config || context;
        const customRaw = request.customImageArtists ?? request.customArtists
            ?? config.customImageArtists ?? config.customArtists ?? '';
        const custom = Array.isArray(customRaw) ? customRaw.join(', ') : customRaw;
        const rawArtist = request.artist;
        // If artist is omitted or is a known style key (some callers pass style in `artist`), resolve preset artists.
        if (rawArtist !== undefined && rawArtist !== null && rawArtist !== '' && !STYLE_KEYS.has(rawArtist)) {
            return rawArtist;
        }
        const style = (typeof rawArtist === 'string' && STYLE_KEYS.has(rawArtist) ? rawArtist : '')
            || request.style || context.style || config.style || 'vertical';
        const cardUtils = typeof window !== 'undefined' ? window.RPHubCardUtils : globalThis.RPHubCardUtils;
        if (cardUtils?.getImageStyleArtists) return cardUtils.getImageStyleArtists(style, custom);
        if (style === 'custom') return custom || '';
        const normalized = normalizeStyleName(style);
        const builtin = typeof window !== 'undefined'
            ? window.RPHubBuiltinContent?.imageStyleArtists
            : globalThis.RPHubBuiltinContent?.imageStyleArtists;
        return builtin?.[normalized] || builtin?.vertical || FALLBACK_ARTISTS.vertical;
    };

    const normalizeStyleName = style => (
        style === 'default' ? 'vertical' : style === 'hentai' ? 'r18' : style
    );

    const resolveArtistsForModel = (request = {}, context = {}, model) => {
        const config = context.config || context;
        const nextRequest = { ...request };
        const nextContext = { ...context, config: { ...config } };
        const forModel = style => normalizeStyleForModel(normalizeStyleName(style), model);
        if (nextRequest.style !== undefined) nextRequest.style = forModel(nextRequest.style);
        if (context.style !== undefined) nextContext.style = forModel(context.style);
        if (nextContext.config.style !== undefined) nextContext.config.style = forModel(nextContext.config.style);
        if (typeof nextRequest.artist === 'string' && STYLE_KEYS.has(nextRequest.artist)) {
            nextRequest.artist = forModel(nextRequest.artist);
        }
        return resolveArtists(nextRequest, nextContext);
    };

    const redactErrorText = (text, secrets = []) => {
        const providers = typeof window !== 'undefined'
            ? window.RPHubImageProviders
            : globalThis.RPHubImageProviders;
        if (providers?.redactSecret) return providers.redactSecret(text, secrets);
        let out = String(text ?? '');
        for (const secret of secrets) {
            const s = String(secret || '').trim();
            if (s) out = out.split(s).join('***');
        }
        return out.replace(/([?&]token=)[^&#\s]*/gi, '$1***');
    };

    const fetchJobJson = async (url, options, fetchImpl, token) => {
        const response = await fetchImpl(url, options);
        const text = await response.text();
        let payload = {};
        try { payload = text ? JSON.parse(text) : {}; } catch { /* handled below */ }
        if (!response.ok) {
            const message = payload.error || text || `HTTP ${response.status}`;
            throw new Error(redactErrorText(message, [token]));
        }
        return payload;
    };

    const capabilities = Object.freeze({
        asyncJobs: true,
        balance: true,
        styles: true,
        negativePrompt: true,
        modelsFetch: false,
        legacyGenerateUrl: true
    });

    const validate = (config = {}, key = '') => {
        const errors = [];
        let baseUrl = '';
        try {
            baseUrl = getBaseUrl({}, config);
        } catch (error) {
            errors.push(error.message);
            baseUrl = '';
        }
        if (!baseUrl) {
            if (!errors.length) errors.push('未配置有效 Base URL');
        } else if (!/^https?:\/\//i.test(baseUrl)) {
            errors.push('Base URL 必须是合法的 http(s) 地址');
        }
        if (!String(key ?? '').trim()) errors.push('STA1N NAI Token 不能为空');
        return { valid: errors.length === 0, errors };
    };

    // Non-billing connectivity probe — matches the original HEAD + no-cors check.
    const probe = async (context = {}) => {
        const fetchImpl = getFetch(context);
        if (!fetchImpl) throw new Error('fetch is not available');
        const baseUrl = getBaseUrl(context);
        const start = Date.now();
        await fetchImpl(baseUrl, { method: 'HEAD', mode: 'no-cors', signal: context.signal });
        return { ok: true, latencyMs: Math.max(0, Date.now() - start) };
    };

    // Quota query — identical to app.js fetchQuota (POST /api/api/getUser with { toUserId }).
    const fetchBalance = async (context = {}) => {
        const fetchImpl = getFetch(context);
        const baseUrl = getBaseUrl(context);
        const token = getToken(null, context);
        if (!token) throw new Error('STA1N NAI Token 不能为空');
        const response = await fetchImpl(`${baseUrl}/api/api/getUser`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ toUserId: token }),
            signal: context.signal
        });
        const data = await response.json();
        if (data?.status === 'ok' && data?.type === 'sta1n') {
            const value = Number.parseInt(data.data?.value, 10);
            if (!Number.isFinite(value)) throw new Error('Invalid quota value');
            return { balance: value, quota: value, value, raw: data };
        }
        throw new Error('获取余额失败');
    };

    const submit = async (request = {}, context = {}) => {
        const fetchImpl = getFetch(context);
        const baseUrl = getBaseUrl(context);
        const token = getToken(request, context);
        const params = { ...(context.config?.params || {}), ...(context.params || {}), ...(request.params || {}) };
        const model = request.model || context.config?.model || 'nai-diffusion-4-5-full';
        const size = request.size || context.config?.size || '竖图';
        const artist = resolveArtistsForModel(request, context, model);
        const payload = {
            tag: request.tag ?? request.prompt,
            token,
            model,
            artist,
            size,
            steps: request.steps ?? params.steps ?? DEFAULT_PARAMS.steps,
            scale: request.scale ?? params.scale ?? DEFAULT_PARAMS.scale,
            cfg: request.cfg ?? params.cfg ?? DEFAULT_PARAMS.cfg,
            sampler: request.sampler ?? params.sampler ?? DEFAULT_PARAMS.sampler,
            negative: [request.negative, request.negativePrompt, params.negative, params.negativePrompt, context.negativePrompt, context.config?.negativePrompt]
                .find(value => typeof value === 'string' && value.trim() !== '') || DEFAULT_NEGATIVE_PROMPT,
            nocache: request.nocache ?? (request.fresh ? '1' : '0'),
            noise_schedule: request.noise_schedule ?? params.noise_schedule ?? DEFAULT_PARAMS.noise_schedule
        };
        return fetchJobJson(`${baseUrl}/api/jobs`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
            signal: context.signal
        }, fetchImpl, token);
    };

    // Single-shot status query; image-generation.js owns interval, retries, timeout and abort.
    const poll = async (task, context = {}) => {
        const fetchImpl = getFetch(context);
        const baseUrl = getBaseUrl(context);
        const token = getToken(task, context);
        const id = typeof task === 'string' ? task : task?.id;
        if (!id) throw new Error('缺少任务 ID');
        return fetchJobJson(
            `${baseUrl}/api/jobs/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}`,
            { signal: context.signal },
            fetchImpl,
            token
        );
    };

    const buildContentUrl = (baseUrl, id, token) =>
        `${baseUrl}/api/jobs/${encodeURIComponent(id)}/content?token=${encodeURIComponent(token)}`;

    // Returns the URL used by <img> (matches original renderGeneratedImageJob).
    const resolveImageUrl = (job, baseUrl, token) => {
        const normalizedBase = String(baseUrl || '').trim().replace(/\/+$/, '') || DEFAULT_BASE_URL;
        if (job?.imageUrl) {
            try {
                return new URL(job.imageUrl, normalizedBase).href;
            } catch {
                return String(job.imageUrl);
            }
        }
        if (job?.id) return buildContentUrl(normalizedBase, job.id, token ?? '');
        return '';
    };

    const stripTokenParam = (url) => {
        try {
            const parsed = new URL(url);
            parsed.searchParams.delete('token');
            return parsed.href;
        } catch {
            return String(url || '').replace(/([?&])token=[^&#]*&?/gi, '$1').replace(/[?&]$/, '');
        }
    };

    // Attempt to fetch the image as a Blob; if CORS blocks reading it, fall back to safe URLs.
    const resolveImage = async (job, context = {}) => {
        const fetchImpl = getFetch(context);
        const baseUrl = getBaseUrl(context);
        const token = getToken(job, context);
        const authedUrl = resolveImageUrl(job, baseUrl, token);
        // Safe persistent URL: mirrors legacy persistence (`job.imageUrl?.split('?')[0]` or id-based path).
        const safeImageUrl = job?.imageUrl
            ? String(job.imageUrl).split('?')[0]
            : (job?.id ? `${baseUrl}/api/jobs/${encodeURIComponent(job.id)}/content` : '');
        if (!authedUrl) return { blob: null, mimeType: '', imageUrl: safeImageUrl, displayUrl: '' };

        if (fetchImpl) {
            try {
                const response = await fetchImpl(authedUrl, { signal: context.signal });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const blob = await response.blob();
                return {
                    blob,
                    mimeType: blob.type || response.headers?.get?.('content-type') || 'image/png',
                    imageUrl: safeImageUrl,
                    displayUrl: authedUrl
                };
            } catch {
                // CORS or network failure: caller can use displayUrl transiently in <img>, persist imageUrl only.
            }
        }
        return {
            blob: null,
            mimeType: '',
            imageUrl: safeImageUrl || stripTokenParam(authedUrl),
            displayUrl: authedUrl
        };
    };

    // Exact replica of character/index.html generateAvatarUrl query construction.
    const buildLegacyGenerateUrl = (request = {}, context = {}) => {
        const baseUrl = getBaseUrl(context);
        const tokenParam = getToken(request, context);
        const model = request.model || context.config?.model || 'nai-diffusion-4-5-full';
        const targetArtists = resolveArtistsForModel(request, context, model);
        const size = request.size || '竖图';
        const nocache = request.nocache ?? '0';
        return `${baseUrl}/generate?tag=${encodeURIComponent(request.tag ?? '')}&token=${tokenParam}&model=${model}&artist=${encodeURIComponent(targetArtists)}&size=${size}&steps=40&scale=6&cfg=0&sampler=k_dpmpp_2m_sde&negative=${request.negative ?? LEGACY_GENERATE_NEGATIVE}&nocache=${nocache}&noise_schedule=karras`;
    };

    const isV5Model = model => String(model || '').startsWith('nai-diffusion-5');

    const filterStylesForModel = (model, styles) => {
        const list = Array.isArray(styles)
            ? styles
            : (typeof window !== 'undefined' && window.RPHubConfig?.uiOptions?.imageStyles) || [];
        if (!isV5Model(model)) return list.slice();
        return list.filter(option => !V5_UNSUPPORTED_STYLES.includes(option.value));
    };

    const normalizeStyleForModel = (style, model) => (
        isV5Model(model) && V5_UNSUPPORTED_STYLES.includes(style) ? 'vertical' : style
    );

    const driver = {
        id: 'sta1n-nai',
        DEFAULT_NEGATIVE_PROMPT,
        V5_UNSUPPORTED_STYLES,
        DEFAULT_PARAMS,
        capabilities,
        validate,
        probe,
        fetchBalance,
        submit,
        poll,
        resolveImageUrl,
        resolveImage,
        buildLegacyGenerateUrl,
        filterStylesForModel,
        normalizeStyleForModel
    };

    if (typeof window !== 'undefined') {
        window.RPHubImageDrivers = window.RPHubImageDrivers || {};
        window.RPHubImageDrivers['sta1n-nai'] = driver;
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = driver;
})();
