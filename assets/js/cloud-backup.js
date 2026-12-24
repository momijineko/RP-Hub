// Local snapshots and read-only migration from the original RP-Hub cloud service.
(function () {
    const apiUrl = (document.querySelector('meta[name="rphub-update-api"]')?.content || '').trim().replace(/\/+$/, '');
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
        'imageGenCount', 'imageProviderVersion', 'imageProviderId', 'imageProviders'
    ];
    const IMAGE_PROVIDER_NON_SECRET_FIELDS = new Set([
        'id', 'name', 'driver', 'baseUrl', 'fallbackBaseUrl', 'authType', 'model', 'defaultModel',
        'style', 'defaultStyle', 'size', 'defaultSize', 'customImageArtists', 'customArtists',
        'supportsBalance', 'supportsStyles', 'supportsModelsFetch', 'defaultSize', 'models'
    ]);
    const BUILT_IN_IMAGE_PROVIDERS = {
        'sta1n-nai': { driver: 'sta1n-nai', baseUrl: 'https://nai.sta1n.cn' },
        'sta1n-ai': { driver: 'openai-images', baseUrl: 'https://sta1n.ai/v1' },
        aihubmix: { driver: 'aihubmix', baseUrl: 'https://aihubmix.com/ai/v1' }
    };
    const SENSITIVE_URL_PARAM_RE = /token|key|auth|secret|password|sign|credential|session|ticket/i;
    const redactUrlCredentials = (value) => {
        if (typeof value !== 'string' || !value) return '';
        try {
            const url = new URL(value);
            url.username = '';
            url.password = '';
            for (const key of [...url.searchParams.keys()]) {
                if (SENSITIVE_URL_PARAM_RE.test(key)) url.searchParams.delete(key);
            }
            return url.toString().replace(/\/+$/, '');
        } catch (_) {
            return value.replace(/([?&](?:token|api_?key|key|auth)=[^&#]*)/gi, '').replace(/\/+$/, '');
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
        const locked = { ...slot, id, driver: preset.driver, baseUrl: preset.baseUrl };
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
            if (key === 'baseUrl' || key === 'fallbackBaseUrl') out[key] = redactUrlCredentials(value);
            else if (key === 'params') continue;
            else out[key] = JSON.parse(JSON.stringify(value ?? ''));
        }
        // Keep non-secret generation params (endpointMode / negativePrompt / seed / endpointOverride) only.
        if (isObject(slot.params)) {
            const params = {};
            for (const key of ['endpointMode', 'negativePrompt', 'negative_prompt', 'seed']) {
                if (slot.params[key] !== undefined) params[key] = String(slot.params[key]);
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
                if (id !== 'custom' && !/^(?:sta1n-nai|sta1n-ai|aihubmix|custom-[\w-]+)$/.test(id)) continue;
                const clean = sanitizeProviderSlotForBackup(id, cfg);
                if (clean) cleanProviders[id] = clean;
            }
            picked.imageProviders = cleanProviders;
        } else {
            delete picked.imageProviders;
        }
        if (picked.imageProviderId && !/^(?:sta1n-nai|sta1n-ai|aihubmix|custom)$/.test(picked.imageProviderId)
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

    const readCloud = async (rawKey, progress) => {
        const key = rawKey.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
        if (!apiUrl || !/^[0-9A-Z]{16}$/.test(key)) throw new Error('请输入原版备份的 16 位密钥');
        const get = async path => {
            const response = await fetch(`${apiUrl}/v1/backup/${key}${path}`, {
                cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer'
            }).catch(() => { throw new Error('无法连接原版备份服务，请稍后重试'); });
            if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || '读取原版备份失败');
            return response;
        };
        const { characters } = await (await get('')).json();
        requireValid(Array.isArray(characters) && characters.length);
        const total = characters.reduce((sum, item) => sum + item.entries.length + 1, 0);
        let count = 0;
        const download = async ({ hash }) => {
            requireValid(/^[a-f0-9]{64}$/.test(hash));
            const bytes = await (await get(`/blobs/${hash}`)).arrayBuffer();
            if (crypto.subtle) {
                const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
                requireValid(Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') === hash);
            }
            progress(`正在读取原版备份 ${++count} / ${total}`);
            return JSON.parse(new TextDecoder().decode(bytes));
        };
        const items = [];
        for (const item of characters) {
            const card = await download(item);
            requireValid(card?.uuid === item.uuid);
            const entries = [];
            for (const entry of item.entries) entries.push({ name: entry.name, id: entry.id, value: await download(entry) });
            items.push({ card, entries });
        }
        return validate({ format, version: 1, items });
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
                        const originsConfirmed = Boolean(slotOrigins && (!localSlot || isSameOriginPair(localOrigins, slotOrigins)));
                        // Never bind this device's stored custom key to an unfamiliar or unconfirmed origin.
                        if (!originsConfirmed) {
                            targetId = window.RPHubImageProviders.createCustomProviderId();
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

    const useBackup = ({ saveAll, toast }) => {
        const backup = Vue.reactive({
            enabled: Boolean(apiUrl), mode: '', busy: false, progress: '', restoreKey: '',
            preview: null, includeConfig: false, error: ''
        });
        let snapshot = null;
        const openBackup = mode => {
            if (backup.busy) return;
            snapshot = null;
            Object.assign(backup, { mode, preview: null, includeConfig: false, error: '', restoreKey: '' });
        };
        const run = async task => {
            if (backup.busy) return;
            backup.busy = true;
            backup.error = '';
            try {
                await task();
            } catch (error) {
                backup.error = error instanceof SyntaxError || error instanceof TypeError
                    ? '无法读取备份，请检查文件格式和内容。' : error.message || '操作失败，请重试。';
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
            window.RPHubCardUtils.downloadBlob(file, `RP-Hub-${stamp}.json`, { revokeDelay: 30_000 });
            backup.mode = '';
            toast('已生成本地备份，请保存下载的 JSON 文件', 'success');
        });
        const previewBackup = file => run(async () => {
            backup.progress = '正在读取备份…';
            snapshot = file ? validate(JSON.parse(await file.text()))
                : await readCloud(backup.restoreKey, text => { backup.progress = text; });
            const local = await window.RPHubStorage.getStoredValue('characters') || [];
            const existing = new Set(local.map(card => card.uuid));
            const { items, config } = snapshot;
            backup.preview = {
                count: items.length, copies: items.filter(({ card }) => existing.has(card.uuid)).length,
                chats: items.reduce((sum, item) => sum + item.entries.filter(entry => entry.name === 'chat').length, 0),
                hasConfig: Boolean(config), filename: file?.name
            };
            backup.includeConfig = false;
        });
        const importBackup = () => run(async () => {
            if (!snapshot || !backup.preview || (!snapshot.items.length && !backup.includeConfig)) return;
            backup.progress = '正在导入…';
            await saveAll();
            const db = window.RPHubStorage;
            db.setWritesPaused(true);
            try {
                await applySnapshot(snapshot, backup.includeConfig);
            } catch (error) {
                db.setWritesPaused(false);
                throw error;
            }
            location.reload();
        });
        return { backup, openBackup, exportLocalBackup, previewBackup, importBackup };
    };
    window.RPHubCloudBackup = Object.freeze({ useBackup });
})();
