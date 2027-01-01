// Pure local JSON/ZIP backups, sanitization, and image cache orphan cleanup.
// Independent from the original cloud service so upstream syncs stay small.
(function (root, factory) {
    const api = factory(root);
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) root.RPHubLocalBackup = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
    'use strict';
    const window = root;
    const format = 'rp-hub-local-backup';
    const scoped = ['chat', 'branches', 'sessions', 'classic_memories'];
    const lists = ['presets', 'regex', 'global_regex', 'worldinfo', 'global_worldinfo', 'global_ui_templates', 'user_profiles'];
    const objects = ['user', 'memory_settings', 'worldinfo_settings'];
    const modelPreferences = [
        'model', 'chatProviderId', 'qualityModel', 'balancedModel', 'fastModel',
        'assistModel', 'assistProviderId', 'assistReasoningEffort'
    ];
    const preferences = [
        ...modelPreferences, 'temperature', 'reasoningEffort', 'stream', 'activeToolAggressiveness', 'useCharacterBackground',
        'immersiveMode', 'showLatestUsageBar', 'showAnkoButton', 'preventTruncation', 'styleFilterEnabled', 'replyAssistEnabled',
        'uiTemplateEnabled', 'uiTemplateModel', 'uiTemplateAnalysisDepth', 'uiTemplateInjectContext',
        'uiTemplateMainModelAnalysis', 'fontSize', 'imageStyle', 'customImageArtists', 'imageModel', 'imageSize',
        'imageGenCount', 'imageProviderVersion', 'imageProviderId', 'imageProviders',
        'imageRefineEnabled', 'imageRefineProviderId', 'imageRefineTrigger', 'imageRefinePrompt', 'imageRefineModel'
    ];
    const IMAGE_PROVIDER_NON_SECRET_FIELDS = new Set([
        'id', 'name', 'driver', 'baseUrl', 'fallbackBaseUrl', 'authType', 'model', 'defaultModel',
        'style', 'stylePresetExplicit', 'defaultStyle', 'size', 'defaultSize', 'customImageArtists', 'customArtists',
        'supportsBalance', 'supportsStyles', 'supportsModelsFetch', 'defaultSize', 'models'
    ]);
    const BUILT_IN_IMAGE_PROVIDERS = {
        'sta1n-nai': { driver: 'sta1n-nai', baseUrl: 'https://nai.sta1n.cn' },
        'sta1n-ai': { driver: 'openai-images', baseUrl: 'https://cdn.sta1n.cn/v1' },
        aihubmix: { driver: 'aihubmix', baseUrl: 'https://aihubmix.com/ai/v1' },
        novelai: { driver: 'novelai', baseUrl: 'https://image.novelai.net' },
        'sd-webui': { driver: 'sd-webui', baseUrl: '' },
        comfyui: { driver: 'comfyui', baseUrl: '' }
    };
    const SENSITIVE_URL_PARAM_RE = /token|key|auth|secret|password|sign|credential|session|ticket/i;
    const redactUrlCredentials = (value) => {
        if (typeof value !== 'string' || !value) return '';
        try {
            const url = new URL(value);
            url.username = '';
            url.password = '';
            url.hash = '';
            for (const key of [...url.searchParams.keys()]) {
                if (SENSITIVE_URL_PARAM_RE.test(key)) url.searchParams.delete(key);
            }
            return url.toString().replace(/\/+$/, '');
        } catch (_) {
            return value.split('#')[0].replace(/([?&](?:token|api_?key|key|auth)=[^&#]*)/gi, '').replace(/\/+$/, '');
        }
    };
    const relativePathFromDir = (dirPath, targetPath) => {
        const dirParts = String(dirPath || '').split('/').filter(Boolean);
        const targetParts = String(targetPath || '').split('/');
        const last = targetParts.pop() || '';
        const dirs = targetParts.slice(1);
        let common = 0;
        while (common < dirParts.length && common < dirs.length && dirParts[common] === dirs[common]) common++;
        const ups = dirParts.length - common;
        const segs = [...Array(ups).fill('..'), ...dirs.slice(common), last].filter(Boolean);
        return segs.join('/') || './';
    };
    // Sanitize endpointOverride at the serialization boundary: strip credentials/fragments, reject cross-origin
    // absolute URLs, and keep relative overrides relative (not rewritten into root paths).
    const sanitizeEndpointOverride = (override, baseUrl) => {
        if (typeof override !== 'string' || !override.trim()) return '';
        const raw = override.trim();
        let base;
        try {
            base = new URL(String(baseUrl || ''));
            if (base.protocol !== 'http:' && base.protocol !== 'https:') return '';
        } catch (_) { return ''; }
        try {
            const baseDir = `${base.pathname.replace(/\/+$/, '')}/`;
            const resolved = new URL(raw, `${base.origin}${baseDir}`);
            if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return '';
            // Reject explicit absolute overrides pointing to a different origin than baseUrl.
            if (/^https?:\/\//i.test(raw) && resolved.origin !== base.origin) return '';
            resolved.username = '';
            resolved.password = '';
            resolved.hash = '';
            for (const key of [...resolved.searchParams.keys()]) {
                if (SENSITIVE_URL_PARAM_RE.test(key)) resolved.searchParams.delete(key);
            }
            if (/^https?:\/\//i.test(raw)) return resolved.href.replace(/\/+$/, '');
            if (raw.startsWith('//')) return `//${resolved.host}${resolved.pathname}${resolved.search}`;
            if (raw.startsWith('/')) return `${resolved.pathname}${resolved.search}`;
            return `${relativePathFromDir(baseDir, resolved.pathname)}${resolved.search}`;
        } catch (_) {
            return '';
        }
    };
    // Keep data: images, credential-free public links, or relative image paths; strip fragments and credentials.
    const sanitizeImageUrlForExport = (value) => {
        if (typeof value !== 'string' || !value) return '';
        if (/^data:image\//i.test(value)) return value;
        if (/([?&](?:token|key|api_?key|auth|secret|signature)=)|\/generate\?/i.test(value)) return '';
        const raw = value.trim();
        try {
            const url = new URL(raw);
            if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
            if (url.username || url.password) return '';
            for (const key of url.searchParams.keys()) {
                if (SENSITIVE_URL_PARAM_RE.test(key)) return '';
            }
            url.hash = '';
            return url.href;
        } catch (_) { /* relative image path */ }
        try {
            if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('\\')) return '';
            const url = new URL(raw, 'https://rphub-relative.invalid');
            if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
            if (url.username || url.password) return '';
            for (const key of url.searchParams.keys()) {
                if (SENSITIVE_URL_PARAM_RE.test(key)) return '';
            }
            url.hash = '';
            if (raw.startsWith('//')) return `//${url.host}${url.pathname}${url.search}`;
            // Keep the original relative path shape (parent dirs and trailing slashes) verbatim, stripping only
            // fragment and credential query params rather than resolving through a synthetic origin.
            const withoutHash = raw.split('#')[0];
            const qIdx = withoutHash.indexOf('?');
            const pathPart = qIdx === -1 ? withoutHash : withoutHash.slice(0, qIdx);
            if (qIdx === -1) return pathPart;
            const params = new URLSearchParams(withoutHash.slice(qIdx + 1));
            for (const key of [...params.keys()]) {
                if (SENSITIVE_URL_PARAM_RE.test(key)) params.delete(key);
            }
            const qs = params.toString();
            return qs ? `${pathPart}?${qs}` : pathPart;
        } catch (_) {
            return '';
        }
    };
    // Ordered per-field request origins: baseUrl must always be a valid http(s) origin to confirm origin;
    // overrideOrigin is null when no endpointOverride is configured.
    const getProviderRequestOrigins = (slot) => {
        let baseOrigin = '';
        try {
            const base = new URL(String(slot?.baseUrl || ''));
            if (base.protocol === 'http:' || base.protocol === 'https:') baseOrigin = base.origin;
        } catch (_) { /* invalid baseUrl */ }
        if (!baseOrigin) return null;
        let overrideOrigin = '';
        const override = String(slot?.params?.endpointOverride || '').trim();
        if (override) {
            try {
                const resolved = new URL(override, `${baseOrigin}/`);
                if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
                overrideOrigin = resolved.origin;
            } catch (_) { return null; }
        }
        return { baseOrigin, overrideOrigin };
    };
    const isSameOriginPair = (a, b) => Boolean(a && b && a.baseOrigin === b.baseOrigin && a.overrideOrigin === b.overrideOrigin);
    const lockBuiltInSlot = (id, slot) => {
        const preset = BUILT_IN_IMAGE_PROVIDERS[id];
        if (!preset) return slot;
        // Fixed-endpoint built-ins lock baseUrl; user-configured built-ins (sd-webui/comfyui) keep their exported URL.
        const locked = { ...slot, id, driver: preset.driver, baseUrl: preset.baseUrl || slot.baseUrl || '' };
        if (locked.params && isObject(locked.params)) {
            const params = { ...locked.params };
            delete params.endpointOverride;
            locked.params = params;
        }
        return locked;
    };
    const sanitizeProviderSlotForBackup = (id, slot) => {
        if (!isObject(slot)) return null;
        const effectiveId = id || slot.id || '';
        const out = {};
        for (const [key, value] of Object.entries(slot)) {
            if (!IMAGE_PROVIDER_NON_SECRET_FIELDS.has(key)) continue;
            if (/key|token|secret|password|auth(?!Type)|credential/i.test(key) && key !== 'authType') continue;
            if (key === 'stylePresetExplicit') {
                if (typeof value === 'boolean') out[key] = value;
                continue;
            }
            if (key === 'baseUrl' || key === 'fallbackBaseUrl') out[key] = redactUrlCredentials(value);
            else if (key === 'params') continue;
            else out[key] = JSON.parse(JSON.stringify(value ?? ''));
        }
        // Keep non-secret generation params (endpointMode / negativePrompt / seed / resolution / moderation / promptOptimize / promptModerationRetry / promptOptimizeModel / GPT API mode fields / endpointOverride) only.
        if (isObject(slot.params)) {
            const params = {};
            for (const key of ['endpointMode', 'negativePrompt', 'negative_prompt', 'seed']) {
                if (slot.params[key] !== undefined) params[key] = String(slot.params[key]);
            }
            if (slot.params.resolution !== undefined) {
                const res = String(slot.params.resolution).trim().toLowerCase();
                if (res === '1k' || res === '2k' || res === '4k') params.resolution = res;
            }
            if (slot.params.moderation !== undefined) {
                const mod = String(slot.params.moderation).trim().toLowerCase();
                if (mod === 'auto' || mod === 'low') params.moderation = mod;
            }
            if (typeof slot.params.promptOptimize === 'boolean') {
                params.promptOptimize = slot.params.promptOptimize;
            }
            if (typeof slot.params.promptModerationRetry === 'boolean') {
                params.promptModerationRetry = slot.params.promptModerationRetry;
            }
            if (slot.params.promptOptimizeModel === 'main' || slot.params.promptOptimizeModel === 'assist') {
                params.promptOptimizeModel = slot.params.promptOptimizeModel;
            }
            if (slot.params.gptApiMode === 'images' || slot.params.gptApiMode === 'responses') {
                params.gptApiMode = slot.params.gptApiMode;
            }
            if (typeof slot.params.responsesModel === 'string') {
                params.responsesModel = slot.params.responsesModel.slice(0, 200);
            }
            if (typeof slot.params.responsesUseInstructions === 'boolean') {
                params.responsesUseInstructions = slot.params.responsesUseInstructions;
            }
            if (typeof slot.params.responsesInstructions === 'string') {
                params.responsesInstructions = slot.params.responsesInstructions.slice(0, 4000);
            }
            if (slot.params.workflowMode === 'custom' || slot.params.workflowMode === 'seedream-edit') {
                params.workflowMode = slot.params.workflowMode;
            }
            if (typeof slot.params.seedreamModel === 'string') {
                params.seedreamModel = slot.params.seedreamModel.slice(0, 80);
            }
            if (typeof slot.params.seedreamSizePreset === 'string') {
                params.seedreamSizePreset = slot.params.seedreamSizePreset.slice(0, 80);
            }
            const cleanOverride = sanitizeEndpointOverride(slot.params.endpointOverride, slot.baseUrl || BUILT_IN_IMAGE_PROVIDERS[effectiveId]?.baseUrl);
            if (cleanOverride) params.endpointOverride = cleanOverride;
            if (Object.keys(params).length) out.params = params;
        }
        return lockBuiltInSlot(effectiveId, out);
    };
    const sanitizePreferencesForBackup = (rawSettings) => {
        const picked = pick(rawSettings || {}, preferences);
        delete picked.imageGenKey;
        if (isObject(picked.imageProviders)) {
            const cleanProviders = {};
            for (const [id, cfg] of Object.entries(picked.imageProviders)) {
                if (id !== 'custom' && !/^(?:sta1n-nai|sta1n-ai|aihubmix|novelai|sd-webui|comfyui|custom-[\w-]+)$/.test(id)) continue;
                const clean = sanitizeProviderSlotForBackup(id, cfg);
                if (clean) cleanProviders[id] = clean;
            }
            picked.imageProviders = cleanProviders;
        } else {
            delete picked.imageProviders;
        }
        if (picked.imageProviderId && !/^(?:sta1n-nai|sta1n-ai|aihubmix|novelai|sd-webui|comfyui|custom)$/.test(picked.imageProviderId)
            && !(isObject(picked.imageProviders) && Object.hasOwn(picked.imageProviders, picked.imageProviderId))) {
            picked.imageProviderId = 'sta1n-nai';
        }
        return picked;
    };
    const sanitizeMessageImagesForBackup = (messages) => (Array.isArray(messages) ? messages.map(msg => {
        if (!isObject(msg) || !Array.isArray(msg.generatedImages)) return msg;
        const helper = window.RPHubImageProviders;
        return {
            ...msg,
            generatedImages: msg.generatedImages.map(record => {
                if (!isObject(record)) return record;
                const base = helper?.sanitizeImageRecord ? helper.sanitizeImageRecord(record) : { ...record };
                const out = {};
                for (const key of ['tag', 'size', 'id', 'status', 'imageUrl', 'providerId', 'model', 'assetId']) {
                    // Never restore model when sanitizer blanked it (secret-like model string).
                    if (base[key] !== undefined && base[key] !== null && base[key] !== '') out[key] = String(base[key]);
                }
                // Never export credential URLs (including /generate?token=... URLs); assetId is local-only.
                out.imageUrl = sanitizeImageUrlForExport(out.imageUrl);
                if (base.assetId) out.assetLocalOnly = true;
                if (out.status === 'failed' && (base.error || record.error)) {
                    out.error = String(window.RPHubImageGeneration?.sanitizeError?.(base.error || record.error) || '生成失败').slice(0, 200);
                }
                return out;
            })
        };
    }) : messages);
    const pick = (source, fields) => Object.fromEntries(fields.filter(key => Object.hasOwn(source, key)).map(key => [key, source[key]]));
    const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
    const owner = id => window.RPHubStoryBranches.getStorySessionOwnerId(id);
    const requireValid = valid => {
        if (!valid) throw new Error('备份格式不正确或数据不完整，请检查备份文件。');
    };
    const validate = snapshot => {
        requireValid(snapshot?.format === format && snapshot.version === 1 && Array.isArray(snapshot.items));
        const ids = new Set();
        for (const { card, entries } of snapshot.items) {
            const id = card?.uuid;
            requireValid(typeof id === 'string' && id.trim() && owner(id) === id && !ids.has(id) && Array.isArray(entries));
            ids.add(id);
            const seen = new Set();
            for (const { name, id: scope, value } of entries) {
                const key = `${name}_${scope}`;
                requireValid(scoped.includes(name) && typeof scope === 'string' && owner(scope) === id && !seen.has(key));
                seen.add(key);
                if (name === 'sessions' || name === 'branches') {
                    requireValid((name !== 'sessions' || scope === id) && Array.isArray(value?.[name]) && value[name].every(isObject));
                } else {
                    requireValid(Array.isArray(value) && value.every(isObject));
                }
            }
        }
        const config = snapshot.config;
        if (config !== undefined) {
            requireValid(isObject(config) && isObject(config.settings) && Array.isArray(config.active_tools)
                && config.active_tools.every(isObject) && lists.every(key => Array.isArray(config[key]) && config[key].every(isObject))
                && objects.every(key => isObject(config[key])));
        }
        requireValid(ids.size || config);
        return snapshot;
    };

    const collect = async () => {
        const db = window.RPHubStorage;
        const cards = await db.getStoredValue('characters') || [];
        // Never export avatar/image URLs carrying tokens (e.g. STA1N /generate?token=... links).
        const items = cards.map(card => {
            const cleanCard = { ...card };
            for (const field of ['avatar', 'avatar_url', 'image']) {
                if (typeof cleanCard[field] === 'string') cleanCard[field] = sanitizeImageUrlForExport(cleanCard[field]);
            }
            return { card: cleanCard, entries: [] };
        });
        const byId = new Map(items.map(item => [item.card.uuid, item]));
        const keys = [...await db.readStorageKeys(db.getMainDb()), ...await db.readStorageKeys(db.getLegacyDb())];
        for (const key of new Set(keys.map(db.getStorageLogicalKey))) {
            const name = scoped.find(prefix => key.startsWith(`${prefix}_`));
            if (!name) continue;
            const id = key.slice(name.length + 1);
            const item = byId.get(owner(id));
            if (!item) continue;
            const value = await db.getScopedStoredValue(name, id);
            if (value !== undefined) item.entries.push({
                name, id, value: name === 'chat' ? sanitizeMessageImagesForBackup(value) : value
            });
        }
        const config = {};
        for (const key of [...lists, ...objects, 'active_profile_id', 'active_tools', 'settings']) {
            config[key] = await db.getStoredValue(key);
        }
        // The built-in image rule embeds the device's token in its generated replacement URL.
        // On startup enforceSpecialRules rebuilds it from the local image settings.
        for (const key of ['regex', 'global_regex']) {
            config[key] = config[key].map(rule => (rule.name || rule.scriptName) === 'NAI画图正则'
                ? { name: 'NAI画图正则', enabled: rule.enabled !== false } : rule);
        }
        config.settings = sanitizePreferencesForBackup(config.settings);
        config.active_tools = config.active_tools.map(tool => pick(tool, ['id', 'enabled', 'resultCount', 'resultCountVersion']));
        return validate({
            format, version: 1, createdAt: new Date().toISOString(),
            // Pure JSON export does not embed IndexedDB blobs; full media bundles require the future ZIP backup.
            mediaBundle: { embedded: false, note: '完整图片媒体包由后续 ZIP 备份支持；assetId 仅在原设备本地有效。' },
            items, config
        });
    };

    // Copy conflicts under a fresh ID, including all session and branch references.
    const remapTemplates = (templates, ids, keepLocal = []) => {
        const local = new Map(keepLocal.map(template => [template.id, template]));
        return templates.map(template => {
            const runtime = { ...local.get(template.id)?.runtimeByCharacter };
            for (const [scope, value] of Object.entries(template.runtimeByCharacter || {})) {
                const id = owner(scope);
                if (ids.has(id)) runtime[ids.get(id) + scope.slice(id.length)] = value;
            }
            return { ...template, runtimeByCharacter: runtime };
        });
    };
    const applySnapshot = async ({ items, config }, includeConfig) => {
        const db = window.RPHubStorage;
        const cards = await db.getStoredValue('characters') || [];
        const existing = new Set(cards.map(card => card.uuid));
        const ids = new Map(items.map(({ card }) => [card.uuid,
            existing.has(card.uuid) ? window.RPHubUtils.generateUUID() : card.uuid]));
        const writes = new Map();
        for (const { card, entries } of items) {
            const uuid = ids.get(card.uuid);
            const copy = { ...card, uuid };
            let transferred = entries;
            if (uuid !== card.uuid) {
                copy.name = `${card.name || '角色'}（导入）`;
                // Keep the preview intact in case the transaction fails and the user retries.
                const chats = [];
                transferred = entries.map(entry => {
                    if (entry.name !== 'chat') return entry;
                    const value = entry.value.map(msg => isObject(msg.tavernBook)
                        ? { ...msg, tavernBook: { ...msg.tavernBook } } : msg);
                    chats.push(value);
                    return { ...entry, value };
                });
                await window.rebindTavernBooks(card, chats, copy);
                if (Array.isArray(card.uiTemplates)) copy.uiTemplates = remapTemplates(card.uiTemplates, ids);
            }
            cards.push(copy);
            for (const { name, id, value } of transferred) {
                writes.set(`${name}_${uuid}${id.slice(card.uuid.length)}`, value);
            }
        }
        writes.set('characters', cards);
        if (includeConfig && config) {
            for (const key of [...lists, ...objects]) writes.set(key, config[key]);
            if (config.active_profile_id) writes.set('active_profile_id', config.active_profile_id);
            writes.set('global_ui_templates', remapTemplates(config.global_ui_templates, ids, await db.getStoredValue('global_ui_templates')));
            const settings = { ...await db.getStoredValue('settings') };
            // A pre-provider backup must not inherit this device's unrelated model bindings.
            if (modelPreferences.some(key => Object.hasOwn(config.settings, key))) {
                for (const key of modelPreferences) delete settings[key];
            }
            // Never read or write rp_hub_image_provider_keys here; local keys are never overwritten by a backup.
            const backupPrefs = sanitizePreferencesForBackup(config.settings);
            delete backupPrefs.imageGenKey;
            const hasLegacyImagePrefs = !(Number(config.settings.imageProviderVersion) >= 1)
                && ['imageModel', 'imageStyle', 'customImageArtists', 'imageSize']
                    .some(key => Object.hasOwn(config.settings, key));
            if (hasLegacyImagePrefs) {
                const migrate = window.RPHubImageProviders?.migrateLegacyBackupPreferences;
                if (typeof migrate === 'function') {
                    const legacyPatch = migrate(config.settings);
                    const nextSlot = legacyPatch.imageProviders['sta1n-nai'];
                    delete nextSlot.key;
                    settings.imageProviders = { ...(settings.imageProviders || {}), 'sta1n-nai': nextSlot };
                    settings.imageProviderVersion = legacyPatch.imageProviderVersion;
                    settings.imageGenCount = legacyPatch.imageGenCount;
                    // Keep the active provider unchanged unless it was the legacy default sta1n-nai.
                    delete backupPrefs.imageProviderVersion;
                    delete backupPrefs.imageProviderId;
                    delete backupPrefs.imageProviders;
                    delete backupPrefs.imageGenCount;
                    for (const key of ['imageModel', 'imageStyle', 'customImageArtists', 'imageSize']) {
                        if (legacyPatch.imageProviders['sta1n-nai'] && key in config.settings) {
                            settings[key] = key === 'imageModel' ? nextSlot.model : key === 'imageStyle' ? nextSlot.style
                                : key === 'customImageArtists' ? nextSlot.customImageArtists : nextSlot.size;
                        }
                    }
                }
            } else if (backupPrefs.imageProviders && Object.keys(backupPrefs.imageProviders).length) {
                // Newer backup carrying provider slots: avoid binding a local custom key ID to an unfamiliar imported domain.
                const localProviders = isObject(settings.imageProviders) ? settings.imageProviders : {};
                const nextProviders = { ...localProviders };
                const idMap = new Map();
                const rawBackupProviders = isObject(config.settings.imageProviders) ? config.settings.imageProviders : {};
                for (const [id, rawSlot] of Object.entries(backupPrefs.imageProviders)) {
                    let targetId = id;
                    let slot = { ...rawSlot };
                    if (id.startsWith('custom-')) {
                        const localSlot = localProviders[id];
                        const rawBackupSlot = rawBackupProviders[id];
                        // Compare origins from the raw request inputs (before endpointOverride sanitation could drop
                        // non-http(s), protocol-relative, or cross-origin overrides) so local keys never bind elsewhere.
                        const incomingSlot = isObject(rawBackupSlot)
                            ? { ...rawBackupSlot, baseUrl: rawBackupSlot.baseUrl ?? rawSlot.baseUrl }
                            : rawSlot;
                        const slotOrigins = getProviderRequestOrigins(incomingSlot);
                        const localOrigins = localSlot ? getProviderRequestOrigins(localSlot) : null;
                        // Require an actual local slot to verify provenance: without one we cannot confirm a
                        // residual key under the same ID was meant for this backup's endpoint.
                        const originsConfirmed = Boolean(localSlot && slotOrigins && localOrigins
                            && isSameOriginPair(localOrigins, slotOrigins));
                        // Never bind this device's stored custom key to an unfamiliar or unconfirmed origin.
                        if (!originsConfirmed) {
                            do {
                                targetId = window.RPHubImageProviders.createCustomProviderId();
                            } while (nextProviders[targetId] || localProviders[targetId] || idMap.has(targetId));
                            idMap.set(id, targetId);
                            slot = { ...slot, id: targetId };
                        }
                    }
                    slot = lockBuiltInSlot(id.startsWith('custom-') ? targetId : id, slot);
                    // Merge only whitelisted non-secret fields; never pull key/imageGenKey from local settings.
                    const merged = { ...slot, id: targetId };
                    if (isObject(slot.params) && Object.keys(slot.params).length) merged.params = { ...slot.params };
                    else delete merged.params;
                    nextProviders[targetId] = merged;
                }
                settings.imageProviders = nextProviders;
                if (backupPrefs.imageProviderId) {
                    const mappedId = idMap.get(backupPrefs.imageProviderId) || backupPrefs.imageProviderId;
                    settings.imageProviderId = nextProviders[mappedId] ? mappedId : 'sta1n-nai';
                }
                if (backupPrefs.imageProviderVersion !== undefined) settings.imageProviderVersion = backupPrefs.imageProviderVersion;
                if (backupPrefs.imageGenCount !== undefined) settings.imageGenCount = backupPrefs.imageGenCount;
                delete backupPrefs.imageProviders;
                delete backupPrefs.imageProviderId;
                delete backupPrefs.imageProviderVersion;
                delete backupPrefs.imageGenCount;
            } else {
                // Older backup with only imageGenCount or individual legacy fields but no imageProviders object.
                delete backupPrefs.imageProviders;
                delete backupPrefs.imageProviderId;
                delete backupPrefs.imageProviderVersion;
            }
            writes.set('settings', { ...settings, ...backupPrefs });
            const tools = await db.getStoredValue('active_tools') || [];
            writes.set('active_tools', tools.map(tool => {
                const saved = config.active_tools.find(item => item.id === tool.id);
                return saved ? { ...tool, ...pick(saved, ['enabled', 'resultCount', 'resultCountVersion']) } : tool;
            }));
        }
        await db.commitBackup(writes, { force: true });
    };

    // --- Full ZIP backup (snapshot JSON + deduplicated local image blobs) ---
    const IMAGE_MIME_EXT = {
        'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg',
        'image/webp': 'webp', 'image/gif': 'gif'
    };
    const EXT_MIME = {
        png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
        webp: 'image/webp', gif: 'image/gif'
    };
    const SUPPORTED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    const ZIP_LIMITS = Object.freeze({ maxFiles: 4096, maxFileSize: 128 * 1024 * 1024, maxTotalSize: 256 * 1024 * 1024 });
    const ANDROID_MAX_BACKUP_BYTES = 96 * 1024 * 1024;
    const isAndroidNativeBackup = () => (
        typeof window !== 'undefined'
        && Boolean(window.Capacitor?.isNativePlatform?.())
        && window.Capacitor?.getPlatform?.() === 'android'
    );
    const activeZipLimits = () => (
        isAndroidNativeBackup()
            ? { maxFiles: ZIP_LIMITS.maxFiles, maxFileSize: 64 * 1024 * 1024, maxTotalSize: ANDROID_MAX_BACKUP_BYTES }
            : ZIP_LIMITS
    );
    const ASSET_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
    const isValidAssetId = id => typeof id === 'string' && ASSET_ID_RE.test(id);
    // Pure-JS SHA-256 fallback so integrity checks never silently pass without crypto.subtle.
    const sha256PureJsHex = (bytes) => {
        const K = [
            0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
            0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
            0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
            0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
            0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
            0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
            0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
            0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
        ];
        const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
        const len = bytes.byteLength;
        const bitLenHi = Math.floor(len / 0x20000000);
        const bitLenLo = (len * 8) >>> 0;
        const paddedLen = Math.ceil((len + 9) / 64) * 64;
        const buf = new Uint8Array(paddedLen);
        buf.set(bytes);
        buf[len] = 0x80;
        const dv = new DataView(buf.buffer);
        dv.setUint32(paddedLen - 8, bitLenHi, false);
        dv.setUint32(paddedLen - 4, bitLenLo, false);
        const w = new Uint32Array(64);
        const rotr = (x, n) => (x >>> n) | (x << (32 - n));
        for (let offset = 0; offset < paddedLen; offset += 64) {
            for (let i = 0; i < 16; i++) w[i] = dv.getUint32(offset + i * 4, false);
            for (let i = 16; i < 64; i++) {
                const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
                const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
                w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
            }
            let [a, b, c, d, e, f, g, h] = H;
            for (let i = 0; i < 64; i++) {
                const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
                const ch = (e & f) ^ (~e & g);
                const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
                const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
                const maj = (a & b) ^ (a & c) ^ (b & c);
                const t2 = (S0 + maj) >>> 0;
                h = g; g = f; f = e; e = (d + t1) >>> 0;
                d = c; c = b; b = a; a = (t1 + t2) >>> 0;
            }
            const next = [a, b, c, d, e, f, g, h];
            for (let i = 0; i < 8; i++) H[i] = (H[i] + next[i]) >>> 0;
        }
        return H.map(v => v.toString(16).padStart(2, '0')).join('');
    };
    const sha256Hex = async (bytes) => {
        if (globalThis.crypto?.subtle) {
            try {
                const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
                return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
            } catch (_) { /* fall through to pure JS implementation */ }
        }
        return sha256PureJsHex(bytes);
    };

    // Independent serialization sanitizer for ZIP backups (leaves readCloud untouched).
    const isUrlLikeField = key => /(?:url|uri|link|href|avatar|image|src)$/i.test(key);
    const isImageFieldName = key => /(?:avatar|image|photo|picture|portrait|icon|banner|cover|background|splash)/i.test(key);
    const deepSanitizeForZipExport = (value, keyName = '', depth = 0) => {
        if (depth > 32 || value === null || value === undefined) return value;
        if (typeof value === 'string') {
            const key = String(keyName || '');
            const trimmed = value.trim();
            const looksLikeUrl = /^(?:https?:\/\/|data:image\/|\/\/)/i.test(trimmed)
                || (isUrlLikeField(key) && trimmed.includes('/'));
            if (isImageFieldName(key) || isUrlLikeField(key)) {
                if (looksLikeUrl || key.startsWith('image')) return sanitizeImageUrlForExport(value);
                return value.split('#')[0];
            }
            if (looksLikeUrl) {
                const clean = redactUrlCredentials(value);
                if (clean !== value) return clean;
                return value.split('#')[0];
            }
            return value;
        }
        if (Array.isArray(value)) return value.map(item => deepSanitizeForZipExport(item, keyName, depth + 1));
        if (!isObject(value)) return value;
        // Delegate image records to the provider-aware sanitizer first, then recurse for nested URLs.
        const input = (keyName === 'generatedImages' || ('imageUrl' in value && 'status' in value))
            ? sanitizeMessageImagesForBackup([{ generatedImages: [value] }])[0].generatedImages[0]
            : value;
        const out = {};
        for (const [k, v] of Object.entries(input)) {
            if (/^(?:key|apiKey|api_key|token|secret|password|authorization|imageGenKey)$/i.test(k)) continue;
            if (k === 'baseUrl' || k === 'fallbackBaseUrl' || k === 'apiUrl') {
                out[k] = redactUrlCredentials(v);
            } else {
                out[k] = deepSanitizeForZipExport(v, k, depth + 1);
            }
        }
        return out;
    };
    const sanitizeSnapshotForZipExport = snapshot => deepSanitizeForZipExport(snapshot, '');

    const getZipApi = () => {
        const zip = window.RPHubImageZip || globalThis.RPHubImageZip;
        if (!zip) throw new Error('ZIP 组件未加载，请刷新页面后重试');
        return zip;
    };
    const resolveImageAssetStore = (store) => {
        if (store) return store;
        const assetsApi = window.RPHubImageAssets || globalThis.RPHubImageAssets;
        if (!assetsApi?.createAssetStore) throw new Error('本地图片存储不可用');
        return assetsApi.createAssetStore({ dbName: 'RPHubDB', storeName: 'store' });
    };
    const detectImageMime = (bytes) => {
        if (!bytes || bytes.byteLength < 3) return null;
        if (bytes.byteLength >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
            && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
        if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
        if (bytes.byteLength >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF'
            && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp';
        if (bytes.byteLength >= 6 && (String.fromCharCode(...bytes.subarray(0, 6)) === 'GIF87a'
            || String.fromCharCode(...bytes.subarray(0, 6)) === 'GIF89a')) return 'image/gif';
        return null;
    };
    const mimeToExt = mime => IMAGE_MIME_EXT[String(mime || '').toLowerCase()] || null;
    const buildAssetPath = (assetId, mime) => `assets/${encodeURIComponent(assetId)}.${mimeToExt(mime)}`;
    const parseAssetPath = (name) => {
        if (typeof name !== 'string' || !name.startsWith('assets/') || name.includes('\\')) return null;
        const file = name.slice('assets/'.length);
        if (!file || file.includes('/')) return null;
        const dot = file.lastIndexOf('.');
        if (dot <= 0) return null;
        const rawId = file.slice(0, dot);
        const ext = file.slice(dot + 1).toLowerCase();
        const mime = EXT_MIME[ext];
        if (!mime) return null;
        let assetId = rawId;
        try { assetId = decodeURIComponent(rawId); } catch (_) { return null; }
        if (!isValidAssetId(assetId)) return null;
        return { assetId, mime };
    };
    const collectAssetIdsDeep = (rootValue, out = new Set()) => {
        const stack = [rootValue];
        const seenObjects = new Set();
        while (stack.length) {
            const cur = stack.pop();
            if (!cur || typeof cur !== 'object' || seenObjects.has(cur)) continue;
            seenObjects.add(cur);
            if (typeof cur.assetId === 'string' && cur.assetId.trim()) out.add(cur.assetId.trim());
            if (Array.isArray(cur)) {
                for (const item of cur) stack.push(item);
            } else {
                for (const value of Object.values(cur)) stack.push(value);
            }
        }
        return out;
    };
    const collectSnapshotAssetIds = snapshot => collectAssetIdsDeep(snapshot.items || []);

    const normalizeZipLimits = (limits = {}) => {
        const maxFiles = Number.isFinite(limits.maxFiles) ? limits.maxFiles : ZIP_LIMITS.maxFiles;
        const maxFileSize = Number.isFinite(limits.maxFileSize) ? limits.maxFileSize : ZIP_LIMITS.maxFileSize;
        const maxTotalSize = Number.isFinite(limits.maxTotalSize) ? limits.maxTotalSize : ZIP_LIMITS.maxTotalSize;
        return { maxFiles, maxFileSize, maxTotalSize };
    };

    const buildZipBackupUnlocked = async ({ assetStore = null, saveAll = null, snapshot = null, limits = ZIP_LIMITS } = {}) => {
        const effectiveLimits = normalizeZipLimits(limits);
        // Exclude backup.json itself from image budget, then account for it separately.
        if (typeof saveAll === 'function') await saveAll();
        const rawSnap = snapshot || await collect();
        validate(rawSnap);
        const snap = sanitizeSnapshotForZipExport(rawSnap);
        const store = resolveImageAssetStore(assetStore);
        const referencedIds = [...collectSnapshotAssetIds(snap)].sort();
        if (referencedIds.length + 1 > effectiveLimits.maxFiles) throw new Error('ZIP 图片条目数超出安全上限');
        const zipEntries = [];
        const manifestAssets = [];
        let imageBytes = 0;
        for (const assetId of referencedIds) {
            if (!isValidAssetId(assetId)) continue;
            const record = store.exportAsset ? await store.exportAsset(assetId) : await store.getAsset(assetId);
            if (!record?.blob) continue;
            const metaSize = Number(record.byteLength);
            const blobSize = Number(record.blob.size);
            const declaredSize = Math.max(
                Number.isFinite(metaSize) && metaSize >= 0 ? metaSize : 0,
                Number.isFinite(blobSize) && blobSize >= 0 ? blobSize : 0
            );
            if (declaredSize > effectiveLimits.maxFileSize) {
                throw new Error(`图片 ${assetId} 超出单文件大小上限，无法导出完整备份`);
            }
            if (imageBytes + declaredSize > effectiveLimits.maxTotalSize) {
                throw new Error('图片总体积超出完整备份上限');
            }
            const bytes = new Uint8Array(await record.blob.arrayBuffer());
            if (bytes.byteLength > effectiveLimits.maxFileSize) {
                throw new Error(`图片 ${assetId} 超出单文件大小上限，无法导出完整备份`);
            }
            // Identify actual format by magic bytes; never guess extension from MIME alone.
            const magicMime = detectImageMime(bytes);
            if (!magicMime || !SUPPORTED_IMAGE_MIMES.has(magicMime)) {
                throw new Error(`图片 ${assetId} 格式不受支持（仅支持 PNG/JPEG/WebP/GIF），请改用轻量 JSON 备份或先转换格式`);
            }
            imageBytes += bytes.byteLength;
            if (imageBytes > effectiveLimits.maxTotalSize) {
                throw new Error('图片总体积超出完整备份上限');
            }
            const path = buildAssetPath(assetId, magicMime);
            zipEntries.push({ name: path, data: bytes });
            manifestAssets.push({
                assetId,
                path,
                mimeType: magicMime,
                size: bytes.byteLength,
                sha256: await sha256Hex(bytes)
            });
        }
        const fullSnapshot = {
            ...snap,
            mediaBundle: { embedded: true, format: 'zip', assetCount: manifestAssets.length, assets: manifestAssets }
        };
        const backupJsonBytes = new TextEncoder().encode(JSON.stringify(fullSnapshot));
        if (backupJsonBytes.byteLength > effectiveLimits.maxFileSize) throw new Error('backup.json 清单超出单文件大小上限');
        if (imageBytes + backupJsonBytes.byteLength > effectiveLimits.maxTotalSize) {
            throw new Error('备份总解压体积（含清单）超出安全上限');
        }
        zipEntries.unshift({ name: 'backup.json', data: backupJsonBytes });
        const zipApi = getZipApi();
        const zipOpts = {
            maxFiles: effectiveLimits.maxFiles,
            maxFileSize: effectiveLimits.maxFileSize,
            maxTotalSize: effectiveLimits.maxTotalSize
        };
        const blob = typeof zipApi.createZipBlob === 'function'
            ? await zipApi.createZipBlob(zipEntries, zipOpts)
            : new Blob([await zipApi.createZip(zipEntries, zipOpts)], { type: 'application/zip' });
        const stamp = fullSnapshot.createdAt.slice(0, 19).replaceAll(':', '-');
        return {
            blob,
            filename: `RP-Hub-Full-${stamp}.zip`,
            assetCount: manifestAssets.length,
            bytes: blob.size,
            imageBytes,
            snapshot: fullSnapshot
        };
    };

    // Serialize with cleanup/import under the shared media lock so referenced images
    // cannot be deleted as orphans mid-export, which would silently omit them from the ZIP.
    const buildZipBackup = (options = {}) => withImageAssetLock('media', () => buildZipBackupUnlocked(options));

    const inspectZipBackup = async (buffer, { assetStore = null, limits = ZIP_LIMITS } = {}) => {
        const effectiveLimits = normalizeZipLimits(limits);
        const files = await getZipApi().readZip(buffer, effectiveLimits);
        const byName = new Map();
        for (const f of files) {
            if (byName.has(f.name)) throw new Error(`ZIP 内存在重复路径：${f.name}`);
            byName.set(f.name, f);
        }
        const manifestFile = byName.get('backup.json');
        if (!manifestFile) throw new Error('ZIP 备份中缺少 backup.json 清单文件');
        let snapshot;
        try { snapshot = JSON.parse(manifestFile.text()); } catch (_) { throw new Error('backup.json 不是有效的 JSON 文件'); }
        byName.delete('backup.json');
        validate(snapshot);

        const manifestEntries = Array.isArray(snapshot.mediaBundle?.assets) ? snapshot.mediaBundle.assets : null;
        if (!manifestEntries || snapshot.mediaBundle?.embedded !== true) {
            throw new Error('ZIP 备份缺少有效的 mediaBundle.assets 图片清单');
        }
        const manifestByPath = new Map();
        const manifestById = new Map();
        for (const entry of manifestEntries) {
            if (!isObject(entry) || typeof entry.path !== 'string') throw new Error('图片清单包含无效条目');
            const parsedPath = parseAssetPath(entry.path);
            if (!parsedPath || !isValidAssetId(entry.assetId) || parsedPath.assetId !== entry.assetId) {
                throw new Error(`图片清单包含非法 assetId 或路径：${entry.path}`);
            }
            if (manifestByPath.has(entry.path)) throw new Error(`图片清单存在重复路径：${entry.path}`);
            if (manifestById.has(entry.assetId)) throw new Error(`图片清单存在重复 assetId：${entry.assetId}`);
            manifestByPath.set(entry.path, entry);
            manifestById.set(entry.assetId, entry);
        }

        const byId = new Map();
        const seenPaths = new Set();
        for (const file of files) {
            if (file.name === 'backup.json') { byName.delete(file.name); continue; }
            const parsed = parseAssetPath(file.name);
            if (!parsed || !isValidAssetId(parsed.assetId)) throw new Error(`ZIP 备份包含非法文件路径或 assetId：${file.name}`);
            if (seenPaths.has(file.name)) throw new Error(`ZIP 备份中路径重复：${file.name}`);
            seenPaths.add(file.name);
            if (byId.has(parsed.assetId)) throw new Error(`ZIP 备份中 assetId 重复：${parsed.assetId}`);
            const declared = manifestByPath.get(file.name);
            if (!declared || declared.assetId !== parsed.assetId) throw new Error(`ZIP 图片未在清单中登记或路径不匹配：${file.name}`);
            const normalizedDeclaredMime = declared.mimeType === 'image/jpg' ? 'image/jpeg' : declared.mimeType;
            if (!SUPPORTED_IMAGE_MIMES.has(normalizedDeclaredMime) || normalizedDeclaredMime !== parsed.mime) {
                throw new Error(`ZIP 图片类型与清单不符：${file.name}`);
            }
            if (!Number.isInteger(declared.size) || declared.size !== file.data.byteLength) {
                throw new Error(`ZIP 图片大小与清单不符：${file.name}`);
            }
            if (file.data.byteLength > effectiveLimits.maxFileSize) throw new Error(`ZIP 图片超出单文件大小上限：${file.name}`);
            const actualMagic = detectImageMime(file.data);
            if (actualMagic !== parsed.mime) throw new Error(`ZIP 图片内容与扩展名类型不符：${file.name}`);
            if (!/^[0-9a-f]{64}$/i.test(String(declared.sha256 || ''))) {
                throw new Error(`ZIP 图片清单缺少有效 SHA-256：${file.name}`);
            }
            const hash = await sha256Hex(file.data);
            if (!hash || hash !== String(declared.sha256).toLowerCase()) {
                throw new Error(`ZIP 图片哈希校验失败：${file.name}`);
            }
            byId.set(parsed.assetId, {
                assetId: parsed.assetId,
                mimeType: parsed.mime,
                sha256: hash,
                byteLength: file.data.byteLength,
                blob: new Blob([file.data], { type: parsed.mime })
            });
            // Drop per-entry references (and zero-copy views into the ZIP buffer) as soon as copied to Blob.
            byName.delete(file.name);
            file.data = null;
        }
        byName.clear();
        files.length = 0;
        // One-to-one correspondence: manifest must not declare entries missing from ZIP assets/*.
        for (const [manifestPath, entry] of manifestByPath) {
            if (!seenPaths.has(manifestPath)) throw new Error(`清单中登记的图片在 ZIP 中缺失：${manifestPath}`);
            if (!byId.has(entry.assetId)) throw new Error(`清单中登记的图片未能导入：${manifestPath}`);
        }
        const referenced = collectSnapshotAssetIds(snapshot);
        const missingAssetIds = [...referenced].filter(id => !byId.has(id));
        return { snapshot, assets: [...byId.values()], missingAssetIds };
    };

    // Collect every assetId referenced by local characters, sessions, branches, and chats.
    // `live` optionally carries in-memory { characters, chatHistory, currentCharacterUuid, scopes } so
    // unsaved messages in the open chat or an active branch are never mistaken for orphans.
    const collectLocalReferencedAssetIds = async ({ db = window.RPHubStorage, live = null } = {}) => {
        const referenced = new Set();
        collectAssetIdsDeep(live, referenced);
        if (!db) return referenced;
        const cards = await db.getStoredValue('characters') || [];
        collectAssetIdsDeep(cards, referenced);
        const branchScopeFn = (base, branchId) => {
            if (!branchId || branchId === 'main') return base;
            return `${base}__branch__${branchId}`;
        };
        const sessionScopeFn = (uuid, sessionId) => {
            if (!sessionId || sessionId === 'main') return uuid;
            return `${uuid}__session__${sessionId}`;
        };
        const chatScopes = new Set();
        const branchScopes = new Set();
        const addSessionTree = (uuid, sessionId, savedBranches, savedSessions) => {
            const sessionScope = sessionScopeFn(uuid, sessionId);
            chatScopes.add(sessionScope);
            chatScopes.add(uuid);
            const sessionIds = new Set(['main']);
            if (Array.isArray(savedSessions?.sessions)) {
                for (const s of savedSessions.sessions) if (s?.id) sessionIds.add(String(s.id));
            }
            for (const sid of sessionIds) {
                const sScope = sessionScopeFn(uuid, sid);
                chatScopes.add(sScope);
                branchScopes.add(sScope);
            }
            const branchIds = new Set(['main']);
            if (Array.isArray(savedBranches?.branches)) {
                for (const b of savedBranches.branches) if (b?.id) branchIds.add(String(b.id));
            }
            for (const bid of branchIds) {
                branchScopes.add(branchScopeFn(sessionScope, bid));
            }
        };

        for (const card of cards) {
            if (!card?.uuid) continue;
            const uuid = card.uuid;
            const savedSessions = await db.getScopedStoredValue('sessions', uuid);
            const rootBranches = await db.getScopedStoredValue('branches', uuid);
            addSessionTree(uuid, 'main', rootBranches, savedSessions);
            const sessionIds = new Set(['main']);
            if (Array.isArray(savedSessions?.sessions)) {
                for (const s of savedSessions.sessions) if (s?.id) sessionIds.add(String(s.id));
            }
            for (const sid of sessionIds) {
                const sScope = sessionScopeFn(uuid, sid);
                const bSaved = sid === 'main' ? rootBranches : await db.getScopedStoredValue('branches', sScope);
                if (Array.isArray(bSaved?.branches)) {
                    for (const b of bSaved.branches) {
                        if (b?.id) chatScopes.add(branchScopeFn(sScope, String(b.id)));
                    }
                }
            }
        }

        // Also scan raw storage keys for any chat_* scopes (covers branches not listed in active metadata or legacy keys).
        if (typeof db.readStorageKeys === 'function') {
            const rawKeys = [
                ...await db.readStorageKeys(db.getMainDb?.()),
                ...await db.readStorageKeys(db.getLegacyDb?.())
            ];
            const logical = rawKeys.map(k => typeof db.getStorageLogicalKey === 'function' ? db.getStorageLogicalKey(k) : String(k));
            for (const key of logical) {
                if (key.startsWith('chat_')) chatScopes.add(key.slice(5));
                else if (key.startsWith('branches_')) branchScopes.add(key.slice(9));
            }
        }
        for (const scope of branchScopes) {
            const value = await db.getScopedStoredValue('branches', scope);
            collectAssetIdsDeep(value, referenced);
        }
        for (const scope of chatScopes) {
            const value = await db.getScopedStoredValue('chat', scope);
            collectAssetIdsDeep(value, referenced);
        }
        return referenced;
    };

    const ORPHAN_GRACE_MS = 120_000;
    const isWithinOrphanGraceWindow = (record, graceMs, now) => {
        if (!Number.isFinite(graceMs) || graceMs <= 0) return false;
        const raw = record?.createdAt;
        const ts = typeof raw === 'number' ? raw : (typeof raw === 'string' ? Date.parse(raw) : NaN);
        return Number.isFinite(ts) && ts > 0 && (now - ts) < graceMs;
    };

    const planOrphanCleanup = async ({ assetStore, db = window.RPHubStorage, live = null, graceMs = ORPHAN_GRACE_MS, now = Date.now() } = {}) => {
        const store = resolveImageAssetStore(assetStore);
        const referenced = await collectLocalReferencedAssetIds({ db, live });
        const allIds = await store.listAssetIds();
        let orphanBytes = 0;
        const orphanIds = [];
        for (const id of allIds) {
            if (referenced.has(String(id))) continue;
            const record = store.getAsset ? await store.getAsset(id) : null;
            // Cross-tab reservation: assets persisted inside the grace window stay protected
            // until whichever tab wrote them finishes saving its chat metadata.
            if (isWithinOrphanGraceWindow(record, graceMs, now)) continue;
            orphanIds.push(id);
            orphanBytes += Number(record?.byteLength ?? record?.blob?.size ?? 0) || 0;
        }
        return { orphanIds, orphanBytes, orphanCount: orphanIds.length, totalCount: allIds.length, referencedIds: referenced };
    };

    // Shared exclusive lock for image asset mutations (cleanup / import / export / save) to
    // serialize writers and prevent deleting an asset a concurrent write has just referenced.
    const imageAssetLocks = globalThis.__RPHubImageAssetLocks || (globalThis.__RPHubImageAssetLocks = new Map());
    const imageAssetSyncScopes = new Map();
    const runImageAssetLocked = (lockKey, fn) => {
        // Track the synchronous call frame so directly nested same-key calls bypass re-acquiring
        // the non-reentrant Web Lock, while concurrent async callers still queue via `imageAssetLocks`.
        imageAssetSyncScopes.set(lockKey, (imageAssetSyncScopes.get(lockKey) || 0) + 1);
        let result;
        try { result = fn(); } finally {
            Promise.resolve().then(() => {
                const count = (imageAssetSyncScopes.get(lockKey) || 1) - 1;
                if (count <= 0) imageAssetSyncScopes.delete(lockKey);
                else imageAssetSyncScopes.set(lockKey, count);
            });
        }
        return Promise.resolve(result);
    };
    const withImageAssetLock = (key, fn) => {
        const lockKey = key || 'default';
        if (imageAssetSyncScopes.has(lockKey)) return runImageAssetLocked(lockKey, fn);
        const prev = imageAssetLocks.get(lockKey) || Promise.resolve();
        const run = prev.catch(() => { }).then(() => {
            const locks = globalThis.navigator?.locks || root?.navigator?.locks;
            if (typeof locks?.request === 'function') {
                return locks.request(`rphub-media:${lockKey}`, () => runImageAssetLocked(lockKey, fn));
            }
            return runImageAssetLocked(lockKey, fn);
        });
        const tail = run.catch(() => { });
        imageAssetLocks.set(lockKey, tail);
        return run.finally(() => {
            if (imageAssetLocks.get(lockKey) === tail) imageAssetLocks.delete(lockKey);
        });
    };

    const executeOrphanCleanup = async ({ assetStore, db = window.RPHubStorage, live = null, expectedIds = null, graceMs = ORPHAN_GRACE_MS, now = Date.now() }) => {
        const store = resolveImageAssetStore(assetStore);
        return withImageAssetLock('media', async () => {
            // Snapshot live refs *before* scanning; merge with fresh refs right before each delete.
            const initialLiveRefs = collectAssetIdsDeep(live, new Set());
            const plan = await planOrphanCleanup({ assetStore: store, db, live, graceMs, now });
            const allow = expectedIds ? new Set(expectedIds.map(String)) : null;
            let deleted = 0;
            let freedBytes = 0;
            for (const id of plan.orphanIds) {
                if (allow && !allow.has(String(id))) continue;
                // Re-read latest in-memory references AND persisted references before deleting this candidate.
                // Any reference added since planning (or unsaved in memory) protects the asset.
                const latestRefs = new Set(initialLiveRefs);
                collectAssetIdsDeep(live, latestRefs);
                const persistedRefs = await collectLocalReferencedAssetIds({ db, live: null });
                for (const refId of persistedRefs) latestRefs.add(refId);
                if (latestRefs.has(String(id))) continue;
                const record = store.getAsset ? await store.getAsset(id) : null;
                if (isWithinOrphanGraceWindow(record, graceMs, Date.now())) continue;
                const size = Number(record?.byteLength ?? record?.blob?.size ?? 0) || 0;
                await store.deleteAsset(id);
                deleted++;
                freedBytes += size;
            }
            const stats = store.getStats ? await store.getStats() : { count: (await store.listAssetIds()).length, totalBytes: 0 };
            return { deleted, freedBytes, stats };
        });
    };

    // Deep-clone a snapshot and rewrite every assetId reference using idRemap.
    const remapSnapshotAssetIds = (snap, idRemap) => {
        const rewrite = (value, seen = new WeakMap()) => {
            if (!value || typeof value !== 'object') return value;
            if (seen.has(value)) return seen.get(value);
            if (Array.isArray(value)) {
                const arr = [];
                seen.set(value, arr);
                for (const item of value) arr.push(rewrite(item, seen));
                return arr;
            }
            const obj = {};
            seen.set(value, obj);
            for (const [k, v] of Object.entries(value)) {
                if (k === 'assetId' && typeof v === 'string' && idRemap.has(v)) obj[k] = idRemap.get(v);
                else obj[k] = rewrite(v, seen);
            }
            return obj;
        };
        const out = { ...snap, items: rewrite(snap.items || []) };
        if (snap.mediaBundle && Array.isArray(snap.mediaBundle.assets)) {
            out.mediaBundle = {
                ...snap.mediaBundle,
                assets: snap.mediaBundle.assets.map(entry => idRemap.has(entry.assetId)
                    ? { ...entry, assetId: idRemap.get(entry.assetId) } : { ...entry })
            };
        }
        return out;
    };

    const createAssetId = () => {
        const cryptoObj = globalThis.crypto || window.crypto;
        if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return `img_${cryptoObj.randomUUID()}`;
        return `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    };

    const useBackup = ({ saveAll, toast, assetStore = null, readCloud = null, apiUrl = '' }) => {
        const backup = Vue.reactive({
            enabled: Boolean(apiUrl), mode: '', busy: false, progress: '', restoreKey: '',
            preview: null, includeConfig: false, error: ''
        });
        let snapshot = null;
        let pendingAssets = [];
        const openBackup = mode => {
            if (backup.busy) return;
            snapshot = null;
            pendingAssets = [];
            Object.assign(backup, { mode, preview: null, includeConfig: false, error: '', restoreKey: '' });
        };
        const run = async task => {
            if (backup.busy) return;
            backup.busy = true;
            backup.error = '';
            try {
                await task();
            } catch (error) {
                const message = error instanceof SyntaxError || error instanceof TypeError
                    ? '无法读取备份，请检查文件格式和内容。' : error.message || '操作失败，请重试。';
                backup.error = message;
                // Surface errors even when the modal is not open (e.g. quick ZIP export entry).
                try { if (typeof toast === 'function') toast(message, 'error'); } catch (_) { }
            } finally {
                backup.busy = false;
                backup.progress = '';
            }
        };
        const exportLocalBackup = () => run(async () => {
            backup.progress = '正在整理本地数据…';
            await saveAll();
            const data = await collect();
            const stamp = data.createdAt.slice(0, 19).replaceAll(':', '-');
            const file = new Blob([JSON.stringify(data)], { type: 'application/json' });
            if (isAndroidNativeBackup() && file.size > ANDROID_MAX_BACKUP_BYTES) {
                throw new Error('备份体积超过 Android 端安全上限（96 MB），请在桌面浏览器中导出');
            }
            const downloadResult = await window.RPHubCardUtils.downloadBlob(file, `RP-Hub-${stamp}.json`, { revokeDelay: 30_000 });
            backup.mode = '';
            toast(
                downloadResult?.displayPath
                    ? `本地备份已保存到 ${downloadResult.displayPath}`
                    : '已生成本地备份，请保存下载的 JSON 文件',
                'success'
            );
        });
        const exportFullBackup = () => run(async () => {
            backup.progress = '正在打包角色数据与图片…';
            const result = await buildZipBackup({
                assetStore,
                limits: activeZipLimits(),
                saveAll: async () => {
                    backup.progress = '正在整理本地数据…';
                    await saveAll();
                }
            });
            const downloadResult = await window.RPHubCardUtils.downloadBlob(result.blob, result.filename, { revokeDelay: 30_000 });
            backup.mode = '';
            toast(
                downloadResult?.displayPath
                    ? `完整 ZIP 备份已保存到 ${downloadResult.displayPath}（含 ${result.assetCount} 张图片）`
                    : `已生成完整 ZIP 备份（含 ${result.assetCount} 张图片）`,
                'success'
            );
        });
        const previewBackup = file => run(async () => {
            backup.progress = '正在读取备份…';
            pendingAssets = [];
            let isZip = false;
            if (file) {
                const name = String(file.name || '');
                isZip = /\.zip$/i.test(name) || file.type === 'application/zip' || file.type === 'application/x-zip-compressed';
                if (!isZip && typeof file.slice === 'function') {
                    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
                    isZip = head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
                }
            }
            let missingAssetIds = [];
            if (isZip) {
                const inspected = await inspectZipBackup(file, { assetStore });
                snapshot = inspected.snapshot;
                pendingAssets = inspected.assets;
                missingAssetIds = inspected.missingAssetIds;
            } else if (file) {
                snapshot = validate(JSON.parse(await file.text()));
            } else {
                if (typeof readCloud !== 'function') throw new Error('原版云端读取组件未加载');
                snapshot = await readCloud(backup.restoreKey, text => { backup.progress = text; });
            }
            const local = await window.RPHubStorage.getStoredValue('characters') || [];
            const existing = new Set(local.map(card => card.uuid));
            const { items, config } = snapshot;
            backup.preview = {
                count: items.length, copies: items.filter(({ card }) => existing.has(card.uuid)).length,
                chats: items.reduce((sum, item) => sum + item.entries.filter(entry => entry.name === 'chat').length, 0),
                hasConfig: Boolean(config), filename: file?.name,
                isZip, assetCount: pendingAssets.length, missingAssetCount: missingAssetIds.length
            };
            backup.includeConfig = false;
        });
        const importBackup = () => run(async () => {
            if (!snapshot || !backup.preview || (!snapshot.items.length && !backup.includeConfig)) return;
            backup.progress = '正在导入…';
            await saveAll();
            await withImageAssetLock('media', async () => {
                const store = pendingAssets.length ? resolveImageAssetStore(assetStore) : null;
                const newlyWrittenIds = [];
                const idRemap = new Map();
                try {
                    if (store) {
                        let importedCount = 0;
                        let reusedCount = 0;
                        for (const item of pendingAssets) {
                            const existing = store.getAsset ? await store.getAsset(item.assetId)
                                : store.exportAsset ? await store.exportAsset(item.assetId) : null;
                            let targetId = item.assetId;
                            if (existing?.blob) {
                                const existingBytes = new Uint8Array(await existing.blob.arrayBuffer());
                                const existingHash = await sha256Hex(existingBytes);
                                const incomingBytes = new Uint8Array(await item.blob.arrayBuffer());
                                const incomingHash = item.sha256 || await sha256Hex(incomingBytes);
                                if (existingHash && existingHash === incomingHash) {
                                    reusedCount++;
                                    continue;
                                }
                                // Same assetId but different content: allocate a fresh assetId and remap all refs.
                                do { targetId = createAssetId(); }
                                while ((store.getAsset && await store.getAsset(targetId)) || idRemap.has(targetId));
                                idRemap.set(item.assetId, targetId);
                            }
                            const res = await store.importAsset(targetId, item.blob, { mimeType: item.mimeType });
                            if (res?.imported) {
                                importedCount++;
                                newlyWrittenIds.push(targetId);
                            }
                        }
                        if (importedCount || reusedCount) {
                            backup.progress = `已导入 ${importedCount} 张新图片${reusedCount ? `，复用 ${reusedCount} 张相同图片` : ''}，正在恢复角色数据…`;
                        }
                    }
                    const db = window.RPHubStorage;
                    const toApply = idRemap.size ? remapSnapshotAssetIds(snapshot, idRemap) : snapshot;
                    db.setWritesPaused(true);
                    try {
                        await applySnapshot(toApply, backup.includeConfig);
                    } catch (error) {
                        db.setWritesPaused(false);
                        throw error;
                    }
                } catch (error) {
                    // Roll back newly imported blobs so a failed restore leaves no orphans.
                    if (store) {
                        for (const id of newlyWrittenIds.reverse()) {
                            try { await store.deleteAsset(id); } catch (_) { }
                        }
                    }
                    throw error;
                }
            });
            location.reload();
        });
        return { backup, openBackup, exportLocalBackup, exportFullBackup, previewBackup, importBackup };
    };
    // Alias kept for callers that want sanitized provider settings only.
    const sanitizeImageProviders = rawSettings => sanitizePreferencesForBackup(rawSettings).imageProviders || {};

    const api = Object.freeze({
        useBackup,
        collect,
        validate,
        applySnapshot,
        exportLocalBackup: collect,
        buildZipBackup,
        inspectZipBackup,
        collectSnapshotAssetIds,
        collectLocalReferencedAssetIds,
        planOrphanCleanup,
        executeOrphanCleanup,
        withImageAssetLock,
        ZIP_LIMITS,
        sha256Hex,
        sha256PureJsHex,
        deepSanitizeForZipExport,
        sanitizeSnapshotForZipExport,
        redactUrlCredentials,
        sanitizeImageProviders,
        sanitizePreferencesForBackup,
        sanitizeImageUrlForExport,
        sanitizeEndpointOverride,
        remapSnapshotAssetIds
    });
    return api;
});
