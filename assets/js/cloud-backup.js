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
        'imageGenCount'
    ];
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
        const items = cards.map(card => ({ card, entries: [] }));
        const byId = new Map(items.map(item => [item.card.uuid, item]));
        const keys = [...await db.readStorageKeys(db.getMainDb()), ...await db.readStorageKeys(db.getLegacyDb())];
        for (const key of new Set(keys.map(db.getStorageLogicalKey))) {
            const name = scoped.find(prefix => key.startsWith(`${prefix}_`));
            if (!name) continue;
            const id = key.slice(name.length + 1);
            const item = byId.get(owner(id));
            if (!item) continue;
            const value = await db.getScopedStoredValue(name, id);
            if (value !== undefined) item.entries.push({ name, id, value });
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
        config.settings = pick(config.settings, preferences);
        config.active_tools = config.active_tools.map(tool => pick(tool, ['id', 'enabled', 'resultCount', 'resultCountVersion']));
        return validate({ format, version: 1, createdAt: new Date().toISOString(), items, config });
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
            writes.set('settings', { ...settings, ...pick(config.settings, preferences) });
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
