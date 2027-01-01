// RP-Hub unified image generation scheduling engine (provider-agnostic).
(function (root, factory) {
    const api = factory(root);
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) root.RPHubImageGeneration = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';

    const LEGACY_PROVIDER_ID = 'sta1n-nai';

    const sleep = (ms, signal) => new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
            return;
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });

    const sanitizeError = (error, secrets = []) => {
        let text = String(error?.message || error?.error || error || '图片生成失败');
        for (const secret of secrets) {
            if (secret && String(secret).length >= 4) {
                text = text.split(String(secret)).join('***');
            }
        }
        // Strip credentials from URLs and query parameters.
        text = text.replace(/(https?:\/\/[^\s?#'"]+)\?[^\s#'"]*/gi, '$1');
        text = text.replace(/([?&](?:token|key|api_?key|auth|signature|access_token)=)[^\s&#]*/gi, '$1***');
        text = text.replace(/(bearer\s+)[a-z0-9._\-]+/gi, '$1***');
        return text.slice(0, 500) || '图片生成失败';
    };

    // Strip query credentials from stored metadata URLs.
    const sanitizeImageUrl = (value) => {
        if (!value || typeof value !== 'string') return '';
        try {
            const isProtocolRelative = value.startsWith('//');
            const parsed = new URL(isProtocolRelative ? `https:${value}` : value);
            parsed.username = '';
            parsed.password = '';
            parsed.search = '';
            parsed.hash = '';
            return isProtocolRelative ? parsed.href.slice('https:'.length) : parsed.href;
        } catch (_) {
            return value.split('?')[0].split('#')[0];
        }
    };

    const isLikelySecret = (value) => /^\s*sk-[A-Za-z0-9_-]{6,}/i.test(String(value || ''));
    const sanitizeImageRecord = (record = {}) => ({
        status: record.status || 'done',
        providerId: record.providerId || '',
        driver: record.driver || '',
        model: isLikelySecret(record.model) ? '' : (record.model || ''),
        id: record.id || record.remoteJobId || record.jobId || '',
        remoteJobId: record.remoteJobId || record.id || record.jobId || '',
        imageUrl: sanitizeImageUrl(record.imageUrl),
        imageUrlStripped: Boolean(record.imageUrlStripped),
        assetId: record.assetId || '',
        blob: record.blob || null,
        mimeType: record.mimeType || record.blob?.type || '',
        width: record.width ?? null,
        height: record.height ?? null
    });

    const CREDENTIAL_PARAM_RE = /(?:^|&)(?:token|api_?key|api-key|key|auth|authorization|access_token|sign|signature|secret|password|credential)=/i;

    const hasCredentialParams = (value) => {
        if (typeof value !== 'string') return false;
        const query = value.includes('?') ? value.slice(value.indexOf('?') + 1).split('#')[0] : '';
        return CREDENTIAL_PARAM_RE.test(query);
    };

    // Protected STA1N task content endpoints require the local token to recover.
    const isProtectedTaskPath = (pathname) => /\/api\/jobs\/[^/]+(?:\/content)?\/?$/i.test(String(pathname || ''));

    const isSafePublicImageUrl = (value) => {
        if (!value || typeof value !== 'string') return false;
        if (hasCredentialParams(value)) return false;
        if (value.startsWith('blob:')) return true;
        try {
            const url = new URL(value);
            return (url.protocol === 'https:' || url.protocol === 'http:') && !isProtectedTaskPath(url.pathname);
        } catch (_) {
            return false;
        }
    };

    const toArray = (registry) => {
        if (!registry) return [];
        if (Array.isArray(registry)) return registry;
        if (registry instanceof Map) return [...registry.values()];
        if (typeof registry.list === 'function') {
            const listed = registry.list();
            if (Array.isArray(listed)) return listed;
        }
        if (typeof registry === 'object') return Object.values(registry);
        return [];
    };

    const lookupRegistry = (registry, id) => {
        if (!registry || !id) return null;
        if (registry instanceof Map) return registry.get(id) || null;
        if (Array.isArray(registry)) {
            return registry.find(item => item && (item.id === id || item.providerId === id || item.driverId === id)) || null;
        }
        if (typeof registry.get === 'function') {
            const got = registry.get(id);
            if (got) return got;
        }
        if (typeof registry === 'object') return registry[id] || null;
        return null;
    };

    const findProviderEntry = (providers, providerId) => {
        if (!providers || !providerId) return null;
        const direct = lookupRegistry(providers, providerId);
        if (direct && (direct.baseUrl !== undefined || direct.driver !== undefined || direct.driverId !== undefined || direct.key)) return direct;
        for (const bag of [providers.imageProviders, providers.configs, providers.providers]) {
            const entry = lookupRegistry(bag, providerId);
            if (entry) return entry;
        }
        const preset = lookupRegistry(providers.PRESETS, providerId);
        if (preset) return { ...preset, id: providerId };
        const fromList = toArray(providers).find(item => item && (item.id === providerId || item.providerId === providerId) && !item.PRESETS);
        return fromList || null;
    };

    const createImageGenerationService = (deps = {}) => {
        const providers = deps.providers || root?.RPHubImageProviders || {};
        const drivers = deps.drivers || root?.RPHubImageDrivers || {};
        const assets = deps.assets || root?.RPHubImageAssets?.createAssetStore?.() || null;
        const depsKeys = deps.keys || null;
        const resolveKey = (providerId, entry, snapshot) => {
            if (snapshot.key !== undefined) return snapshot.key || '';
            if (snapshot.apiKey !== undefined) return snapshot.apiKey || '';
            if (entry?.key || entry?.apiKey) return entry.key || entry.apiKey || '';
            const keySources = [snapshot.keys, depsKeys, providers?.keys, root?.RPHubImageProviderKeys];
            for (const source of keySources) {
                if (!source) continue;
                if (typeof source === 'function') { const v = source(providerId); if (v) return v; }
                else if (source[providerId]) return source[providerId];
            }
            return '';
        };
        const fetchImpl = deps.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);
        const pollIntervalMs = deps.pollIntervalMs ?? 150;
        const tasks = new Map();

        const getDriver = (driverId) => {
            if (driverId && typeof driverId === 'object') return driverId;
            const found = lookupRegistry(drivers, driverId);
            if (found) return found;
            const fromList = toArray(drivers).find(item => item && (item.id === driverId || item.driverId === driverId));
            return fromList || null;
        };

        const resolveProviderContext = (providerId, snapshot = {}) => {
            const entry = findProviderEntry(providers, providerId) || {};
            const resolvedId = entry.id || entry.providerId || providerId || LEGACY_PROVIDER_ID;
            const driverId = typeof snapshot.driverId === 'string' ? snapshot.driverId
                : typeof snapshot.driver === 'string' ? snapshot.driver
                    : typeof entry.driverId === 'string' ? entry.driverId
                        : typeof entry.driver === 'string' ? entry.driver : resolvedId;
            const driver = (snapshot.driver && typeof snapshot.driver === 'object' ? snapshot.driver : null)
                || getDriver(driverId)
                || getDriver(resolvedId);
            if (!driver) throw new Error(`未找到生图驱动：${driverId}`);

            const pick = (key, fallback) => snapshot[key] !== undefined ? snapshot[key]
                : entry[key] !== undefined ? entry[key] : fallback;
            const customArtistsRaw = snapshot.customArtists !== undefined ? snapshot.customArtists
                : snapshot.customImageArtists !== undefined ? snapshot.customImageArtists
                    : entry.customArtists !== undefined ? entry.customArtists
                        : (entry.customImageArtists ?? '');
            // Keep artist strings as a single string so drivers can prepend them verbatim;
            // sta1n-nai handles string customArtists natively too.
            const customArtists = customArtistsRaw ?? '';
            const params = { ...(entry.params || {}), ...(snapshot.params || {}) };
            const key = pick('key', undefined) ?? pick('apiKey', undefined) ?? '';

            const resolvedBaseUrl = snapshot.baseUrl !== undefined ? snapshot.baseUrl
                : entry.baseUrl !== undefined ? entry.baseUrl
                    : snapshot.apiUrl !== undefined ? snapshot.apiUrl
                        : entry.apiUrl !== undefined ? entry.apiUrl : undefined;

            return {
                providerId: resolvedId,
                driverId,
                driver,
                baseUrl: resolvedBaseUrl,
                model: pick('model', '') || '',
                style: pick('style', '') || '',
                customArtists,
                size: snapshot.size || entry.size || entry.defaultSize || '',
                authType: pick('authType', entry.authType || '') || '',
                key: key || resolveKey(resolvedId, entry, snapshot),
                params
            };
        };

        const getDriverSecrets = (context, options = {}) => [
            context?.key, options?.key, options?.apiKey, options?.token
        ].filter(Boolean);

        const callDriverMethod = async (methodName, providerId, options = {}, unsupportedResult) => {
            const context = resolveProviderContext(providerId, options.snapshot || options);
            const fn = context.driver?.[methodName];
            const caps = context.driver?.capabilities || {};
            const capBlocked = (methodName === 'listModels' && caps.models === false)
                || (methodName === 'fetchBalance' && caps.balance === false);
            if (typeof fn !== 'function' || capBlocked) {
                if (unsupportedResult !== undefined) return unsupportedResult;
                throw new Error(`当前生图驱动不支持 ${methodName}`);
            }
            try {
                const result = await fn.call(context.driver, {
                    ...context,
                    config: context,
                    ...options,
                    fetchImpl: options.fetchImpl || fetchImpl
                });
                if (methodName === 'listModels' && Array.isArray(result)) {
                    return { supported: true, models: result };
                }
                return result;
            } catch (error) {
                throw new Error(sanitizeError(error, getDriverSecrets(context, options)));
            }
        };

        const probe = (providerId, options = {}) => callDriverMethod('probe', providerId, options);
        const listModels = (providerId, options = {}) =>
            callDriverMethod('listModels', providerId, options, { supported: false, models: [] });
        const fetchBalance = (providerId, options = {}) =>
            callDriverMethod('fetchBalance', providerId, options, { supported: false, balance: null });

        const hasSta1nLocalKey = (context) => {
            if (!context || typeof context !== 'object') {
                const entry = findProviderEntry(providers, LEGACY_PROVIDER_ID);
                return Boolean(String(entry?.key || entry?.apiKey || '').trim());
            }
            if (typeof context.getKey === 'function') {
                return Boolean(String(context.getKey(LEGACY_PROVIDER_ID) || '').trim());
            }
            if (context.keys && typeof context.keys === 'object') {
                return Boolean(String(context.keys[LEGACY_PROVIDER_ID] || '').trim());
            }
            if (typeof depsKeys === 'function') {
                if (String(depsKeys(LEGACY_PROVIDER_ID) || '').trim()) return true;
            } else if (depsKeys && String(depsKeys[LEGACY_PROVIDER_ID] || '').trim()) return true;
            if (providers?.keys && String(providers.keys[LEGACY_PROVIDER_ID] || '').trim()) return true;
            if (context.providers) {
                const entry = findProviderEntry(context.providers, LEGACY_PROVIDER_ID);
                if (entry) return Boolean(String(entry.key || entry.apiKey || '').trim());
            }
            const entry = context[LEGACY_PROVIDER_ID];
            if (entry && typeof entry === 'object') return Boolean(String(entry.key || entry.apiKey || '').trim());
            // Explicit settings snapshot only counts when it belongs to sta1n-nai (or legacy unscoped).
            if (context.providerId === LEGACY_PROVIDER_ID || context.providerId === undefined) {
                return Boolean(String(context.key || context.apiKey || context.imageGenKey || '').trim());
            }
            return false;
        };

        const isLegacyPrivateUrl = (url, resolvedProviderId) => {
            if (hasCredentialParams(url)) return true;
            try {
                const parsed = new URL(url);
                if (isProtectedTaskPath(parsed.pathname)) {
                    if (resolvedProviderId === LEGACY_PROVIDER_ID) return true;
                    const entry = findProviderEntry(providers, LEGACY_PROVIDER_ID);
                    const baseUrl = entry?.baseUrl || 'https://nai.sta1n.cn';
                    return parsed.origin === new URL(baseUrl).origin;
                }
            } catch (_) { }
            return false;
        };

        const resolveHistoryImage = async (saved = {}, context = {}) => {
            const savedProviderId = saved.providerId || LEGACY_PROVIDER_ID;
            const canUseLegacyOrigin = savedProviderId === LEGACY_PROVIDER_ID;
            let imageUrl = typeof saved.imageUrl === 'string' ? saved.imageUrl.trim() : '';
            const hadImageUrl = Boolean(imageUrl);
            let jobIdFromUrl = '';
            // Legacy relative imageUrl (e.g. /api/jobs/<id>/content?token=...) resolves against original sta1n host.
            if (imageUrl && !/^[a-z][a-z0-9+.-]*:/i.test(imageUrl) && imageUrl.startsWith('/')) {
                if (!canUseLegacyOrigin) {
                    imageUrl = '';
                } else {
                    try {
                        imageUrl = new URL(imageUrl, 'https://nai.sta1n.cn').href;
                    } catch (_) { imageUrl = ''; }
                }
            }
            if (imageUrl) {
                try {
                    const match = new URL(imageUrl).pathname.match(/\/api\/jobs\/([^/]+)(?:\/content)?\/?$/i);
                    if (match) jobIdFromUrl = decodeURIComponent(match[1]);
                } catch (_) { }
            }

            if (saved.assetId && assets?.getAsset) {
                try {
                    const asset = await assets.getAsset(saved.assetId);
                    if (asset && asset.blob) {
                        return {
                            source: 'asset',
                            blob: asset.blob,
                            assetId: saved.assetId,
                            mimeType: asset.mimeType || asset.blob.type || ''
                        };
                    }
                } catch (_) { /* fall through to other sources */ }
            }

            if (isSafePublicImageUrl(imageUrl) && !isLegacyPrivateUrl(imageUrl, savedProviderId)) {
                return { source: 'url', url: imageUrl };
            }

            const protectedJobId = (imageUrl && isLegacyPrivateUrl(imageUrl, savedProviderId)) ? jobIdFromUrl : '';
            const legacyJobId = imageUrl ? protectedJobId : (hadImageUrl ? '' : (saved.id || ''));
            if (savedProviderId === LEGACY_PROVIDER_ID && legacyJobId && hasSta1nLocalKey(context)) {
                return {
                    source: 'driver-job',
                    providerId: LEGACY_PROVIDER_ID,
                    jobId: legacyJobId
                };
            }

            let reason = '历史图片不可用';
            if (imageUrl && !isSafePublicImageUrl(imageUrl)) reason = '图片链接包含凭据或无效';
            else if (savedProviderId === LEGACY_PROVIDER_ID && legacyJobId && !hasSta1nLocalKey(context)) {
                reason = '未配置 sta1n-nai 密钥，无法拉取原服务历史图片';
            } else if (savedProviderId !== LEGACY_PROVIDER_ID && saved.id && !imageUrl) {
                reason = '非 sta1n-nai 任务不支持跨服务拉取旧图';
            }
            return { source: 'missing', reason };
        };

        const runGeneration = async (context, request, signal, notify) => {
            const driver = context.driver;
            const artist = request.artist !== undefined ? request.artist : context.style;
            const timeoutMs = Number(request.timeoutMs ?? context.params.timeoutMs) || 180000;
            const deadline = Date.now() + timeoutMs;
            const deadlineController = new AbortController();
            const deadlineTimer = setTimeout(() => deadlineController.abort(), Math.max(0, timeoutMs));
            const taskController = new AbortController();
            const onTaskUserAbort = () => taskController.abort();
            const onTaskDeadlineAbort = () => taskController.abort();
            if (signal?.aborted || deadlineController.signal.aborted) taskController.abort();
            else {
                signal?.addEventListener('abort', onTaskUserAbort, { once: true });
                deadlineController.signal.addEventListener('abort', onTaskDeadlineAbort, { once: true });
            }
            const makeAbortError = () => Object.assign(new Error('已取消'), { name: 'AbortError' });
            const raceWithTaskLimits = (promise) => {
                if (signal?.aborted) return Promise.reject(makeAbortError());
                if (deadlineController.signal.aborted || Date.now() >= deadline) return Promise.reject(new Error('图片生成超时'));
                let onUserAbortReject;
                let onDeadlineReject;
                const userAborted = new Promise((_, reject) => {
                    onUserAbortReject = () => reject(makeAbortError());
                    signal?.addEventListener('abort', onUserAbortReject, { once: true });
                });
                const deadlineExpired = new Promise((_, reject) => {
                    onDeadlineReject = () => reject(new Error('图片生成超时'));
                    deadlineController.signal.addEventListener('abort', onDeadlineReject, { once: true });
                });
                return Promise.race([
                    Promise.resolve(promise),
                    deadlineExpired,
                    userAborted
                ]).finally(() => {
                    signal?.removeEventListener('abort', onUserAbortReject);
                    deadlineController.signal.removeEventListener('abort', onDeadlineReject);
                });
            };
            const payload = {
                ...context,
                config: context,
                prompt: request.prompt,
                tag: request.prompt,
                ...(request.inputImage !== undefined ? { inputImage: request.inputImage } : {}),
                model: request.model || context.model,
                size: request.size !== undefined ? request.size : context.size,
                ...(request.resolution !== undefined ? { resolution: request.resolution } : {}),
                ...(request.moderation !== undefined ? { moderation: request.moderation } : {}),
                artist,
                artists: artist,
                customArtists: request.customArtists !== undefined ? request.customArtists
                    : (typeof artist === 'string' && artist && !/^(?:vertical|comicDoujin|r18|lolita25d|anime|galgame|custom|default|hentai)$/.test(artist)
                        ? artist
                        : context.customArtists),
                negativePrompt: request.negativePrompt,
                params: { ...context.params, ...(request.params || {}) },
                purpose: request.purpose || 'chat',
                fresh: Boolean(request.fresh),
                signal: taskController.signal,
                ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
                fetchImpl,
                onProgress: notify
            };

            const isDoneStatus = job => ['done', 'succeeded', 'success'].includes(job?.status);
            const isFailedStatus = job => ['failed', 'error', 'cancelled'].includes(job?.status);
            const hasInlineResult = job => Boolean(job?.blob || job?.base64 || (job?.imageUrl && !job?.id && !job?.jobId && !job?.remoteJobId));

            let finalJob = null;
            let result = {};
            let jobIdForImage = '';
            try {
                if (typeof driver.submit === 'function' && typeof driver.poll === 'function') {
                    const submitted = await raceWithTaskLimits(driver.submit(payload, payload));
                    if (hasInlineResult(submitted) || isDoneStatus(submitted)) {
                        notify(submitted);
                        finalJob = submitted;
                    } else if (isFailedStatus(submitted)) {
                        throw new Error(submitted?.error || submitted?.message || '图片生成失败');
                    } else {
                        const jobId = submitted?.id || submitted?.jobId || submitted?.remoteJobId || (typeof submitted === 'string' ? submitted : '');
                        notify(submitted || { status: 'queued' });
                        let pollErrors = 0;
                        const interval = request.pollIntervalMs ?? context.params.pollIntervalMs ?? driver.pollIntervalMs ?? pollIntervalMs;
                        const maxAttempts = Number(request.maxPollAttempts ?? context.params.maxPollAttempts) || 600;
                        for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
                            if (signal?.aborted) throw makeAbortError();
                            if (deadlineController.signal.aborted || Date.now() >= deadline) break;
                            const pollController = new AbortController();
                            const onTaskAbort = () => pollController.abort();
                            taskController.signal.addEventListener('abort', onTaskAbort, { once: true });
                            let job;
                            try {
                                job = await raceWithTaskLimits(
                                    driver.poll(jobId, { ...payload, job: submitted, signal: pollController.signal })
                                );
                                pollErrors = 0;
                            } catch (error) {
                                if (signal?.aborted) throw makeAbortError();
                                if (deadlineController.signal.aborted || Date.now() >= deadline) break;
                                if (++pollErrors >= 5) throw error;
                                try {
                                    await sleep(Math.min(interval, Math.max(0, deadline - Date.now())), taskController.signal);
                                } catch (sleepErr) {
                                    if (signal?.aborted) throw makeAbortError();
                                    if (deadlineController.signal.aborted || Date.now() >= deadline) break;
                                    throw sleepErr;
                                }
                                continue;
                            } finally {
                                taskController.signal.removeEventListener('abort', onTaskAbort);
                            }
                            // Reject late results from polls that ignored abort or resolved after the deadline.
                            if (signal?.aborted) throw makeAbortError();
                            if (deadlineController.signal.aborted || Date.now() >= deadline) break;
                            notify(job);
                            if (isDoneStatus(job) || job?.blob || job?.base64) {
                                finalJob = job;
                                break;
                            }
                            if (isFailedStatus(job)) {
                                throw new Error(job?.error || job?.message || '图片生成失败');
                            }
                            try {
                                await sleep(Math.min(interval, Math.max(0, deadline - Date.now())), taskController.signal);
                            } catch (sleepErr) {
                                if (signal?.aborted) throw makeAbortError();
                                if (deadlineController.signal.aborted || Date.now() >= deadline) break;
                                throw sleepErr;
                            }
                        }
                        if (!finalJob) throw new Error('图片生成超时');
                    }
                } else if (typeof driver.generate === 'function') {
                    finalJob = await raceWithTaskLimits(driver.generate(payload, payload));
                } else if (typeof driver.submit === 'function') {
                    finalJob = await raceWithTaskLimits(driver.submit(payload, payload));
                } else {
                    throw new Error('当前生图驱动不支持图片生成');
                }

                if (finalJob && (isFailedStatus(finalJob) || isFailedStatus({ status: finalJob.status }))) {
                    throw new Error(finalJob.error || finalJob.message || '图片生成失败');
                }
                result = (finalJob && (finalJob.data && (finalJob.data.blob || finalJob.data.base64 || finalJob.data.imageUrl)))
                    ? { ...finalJob, ...finalJob.data } : (finalJob || {});

                // STA1N NAI async jobs return job metadata from poll(); fetch image bytes via driver.resolveImage
                // so callers receive a Blob/assetId (and a transient authed displayUrl when CORS blocks Blob fetch).
                jobIdForImage = result.id || result.jobId || result.remoteJobId || '';
                if (typeof driver.resolveImage === 'function' && !result.blob && !result.base64) {
                    try {
                        const resolved = await raceWithTaskLimits(driver.resolveImage({ ...result, id: jobIdForImage }, {
                            ...context,
                            config: { ...context, baseUrl: context.baseUrl },
                            key: context.key,
                            fetchImpl,
                            signal: taskController.signal
                        }));
                        if (resolved) Object.assign(result, {
                            blob: resolved.blob || result.blob || null,
                            mimeType: resolved.mimeType || result.mimeType || '',
                            imageUrl: resolved.imageUrl || result.imageUrl || '',
                            displayUrl: resolved.displayUrl || ''
                        });
                    } catch (error) {
                        if (signal?.aborted) throw makeAbortError();
                        if (deadlineController.signal.aborted || Date.now() >= deadline) {
                            throw new Error('图片生成超时');
                        }
                        /* fall back to URL below */
                    }
                }
            } finally {
                clearTimeout(deadlineTimer);
                signal?.removeEventListener('abort', onTaskUserAbort);
                deadlineController.signal.removeEventListener('abort', onTaskDeadlineAbort);
            }

            const persistAsset = request.persistAsset !== undefined
                ? Boolean(request.persistAsset)
                : (request.purpose !== 'test' && request.purpose !== 'avatar');
            let assetId = '';
            let assetWarning = '';
            if (assets && persistAsset) {
                try {
                    let savedMeta = null;
                    if (result.blob) {
                        savedMeta = await assets.saveBlob(result.blob, {
                            mimeType: result.mimeType || result.blob.type,
                            width: result.width,
                            height: result.height
                        });
                    } else if (result.base64) {
                        savedMeta = await assets.saveBase64(result.base64, result.mimeType || 'image/png', {
                            width: result.width,
                            height: result.height
                        });
                    }
                    if (savedMeta?.code === 'QUOTA_EXCEEDED') {
                        assetWarning = savedMeta.message;
                    } else if (savedMeta?.assetId) {
                        assetId = savedMeta.assetId;
                    }
                } catch (error) {
                    assetWarning = sanitizeError(error, [context.key]);
                }
            }

            const modelUsed = request.model || context.model || '';
            const record = sanitizeImageRecord({
                status: 'done',
                providerId: context.providerId,
                driver: context.driverId,
                model: modelUsed,
                id: jobIdForImage || result.remoteJobId || '',
                remoteJobId: result.remoteJobId || result.id || '',
                imageUrl: result.imageUrl || '',
                imageUrlStripped: result.imageUrlStripped,
                assetId,
                blob: result.blob || null,
                mimeType: result.mimeType || result.blob?.type || '',
                width: result.width ?? null,
                height: result.height ?? null
            });
            if (assetWarning) record.warning = assetWarning;
            if (request.purpose === 'test' && result.apiMode) record.apiMode = result.apiMode;
            // Transient in-memory only (stripped before persistence by app.js): allows <img> display when
            // the provider serves images with token-authenticated URLs and blocks cross-origin fetch.
            if (!record.blob && result.displayUrl && typeof result.displayUrl === 'string') {
                record.displayUrl = result.displayUrl;
            }
            notify(record);
            return record;
        };

        const abortResult = () => ({ status: 'failed', code: 'ABORTED', error: '图片生成已取消' });

        const generate = (request = {}) => {
            const { taskKey, fresh = false, onProgress, signal } = request;
            if (signal?.aborted) return Promise.resolve(abortResult());

            if (!fresh && taskKey && tasks.has(taskKey)) {
                const existing = tasks.get(taskKey);
                const listener = typeof onProgress === 'function' ? onProgress : null;
                if (listener) {
                    existing.listeners.add(listener);
                    if (existing.lastProgress) {
                        try { listener(existing.lastProgress); } catch (_) { }
                    }
                }
                if (!signal) return existing.promise;
                return Promise.race([
                    existing.promise,
                    new Promise(resolve => {
                        signal.addEventListener('abort', () => resolve(abortResult()), { once: true });
                    })
                ]).finally(() => {
                    if (listener) existing.listeners.delete(listener);
                });
            }

            let context;
            try {
                context = resolveProviderContext(request.providerId, request.snapshot || request.settings || {});
            } catch (error) {
                return Promise.resolve({ status: 'failed', error: sanitizeError(error) });
            }

            const controller = new AbortController();
            const linkAbort = () => controller.abort();
            signal?.addEventListener('abort', linkAbort, { once: true });

            const entry = {
                listeners: new Set(),
                lastProgress: null,
                promise: null
            };
            const notify = (progress) => {
                entry.lastProgress = progress;
                if (typeof onProgress === 'function') {
                    try { onProgress(progress); } catch (_) { }
                }
                for (const listener of [...entry.listeners]) {
                    try { listener(progress); } catch (_) { }
                }
            };

            entry.promise = runGeneration(context, request, controller.signal, notify)
                .catch(error => {
                    if (error?.name === 'AbortError' || controller.signal.aborted) return abortResult();
                    const httpStatus = Number(error?.status || 0);
                    const code = typeof error?.code === 'string' ? error.code : '';
                    const policyBlocked = Boolean(error?.policyBlocked);
                    const secrets = [];
                    if (context.key) {
                        const rawKey = String(context.key).trim();
                        secrets.push(rawKey);
                        if (context.authType === 'basic') {
                            try {
                                if (rawKey.startsWith('Basic ')) {
                                    const token = rawKey.slice(6).trim();
                                    if (token) secrets.push(token);
                                    const decoded = typeof Buffer !== 'undefined'
                                        ? Buffer.from(token, 'base64').toString('utf8')
                                        : decodeURIComponent(escape(atob(token)));
                                    if (decoded) {
                                        secrets.push(decoded);
                                        const idx = decoded.indexOf(':');
                                        if (idx >= 0 && decoded.slice(idx + 1)) secrets.push(decoded.slice(idx + 1));
                                    }
                                } else {
                                    const token = typeof Buffer !== 'undefined' ? Buffer.from(rawKey, 'utf8').toString('base64') : btoa(unescape(encodeURIComponent(rawKey)));
                                    if (token) secrets.push(token);
                                    const idx = rawKey.indexOf(':');
                                    if (idx >= 0 && rawKey.slice(idx + 1)) secrets.push(rawKey.slice(idx + 1));
                                }
                            } catch (_) { /* ignore decode errors */ }
                        }
                    }
                    if (context.params?.comfyOrgApiKey) secrets.push(context.params.comfyOrgApiKey);
                    return {
                        status: 'failed',
                        error: sanitizeError(error, secrets),
                        providerId: context.providerId,
                        ...(httpStatus > 0 ? { httpStatus } : {}),
                        ...(code ? { code } : {}),
                        ...(policyBlocked ? { policyBlocked: true } : {})
                    };
                })
                .finally(() => {
                    signal?.removeEventListener('abort', linkAbort);
                    entry.listeners.clear();
                    if (taskKey && tasks.get(taskKey) === entry) tasks.delete(taskKey);
                });

            if (!fresh && taskKey) tasks.set(taskKey, entry);
            return entry.promise;
        };

        return {
            getDriver,
            resolveProviderContext,
            probe,
            listModels,
            fetchBalance,
            generate,
            resolveHistoryImage,
            sanitizeImageRecord,
            sanitizeError
        };
    };

    return {
        createImageGenerationService,
        sanitizeImageRecord,
        sanitizeError
    };
});
