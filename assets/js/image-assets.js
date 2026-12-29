// RP-Hub local Blob image asset storage (IndexedDB structured clone + optional adapter).
(function (root, factory) {
    const api = factory();
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) root.RPHubImageAssets = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const ASSET_KEY_PREFIX = 'rp_hub_image_asset_';

    const createAssetId = () => {
        const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
        if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
            return `img_${cryptoObj.randomUUID()}`;
        }
        return `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    };

    const decodeBase64 = (value) => {
        const clean = String(value || '').replace(/\s+/g, '');
        if (typeof atob === 'function') {
            const binary = atob(clean);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            return bytes;
        }
        return new Uint8Array(Buffer.from(clean, 'base64'));
    };

    const base64ToBlob = (base64, mimeType = 'image/png') => {
        if (typeof base64 !== 'string' || !base64.trim()) {
            throw new Error('base64 内容为空');
        }
        let payload = base64.trim();
        let resolvedMime = mimeType || 'image/png';
        const match = /^data:([^;,]+)?(;charset=[^;,]+)?;base64,/i.exec(payload);
        if (match) {
            if (match[1]) resolvedMime = match[1];
            payload = payload.slice(match[0].length);
        } else if (payload.startsWith('data:')) {
            const comma = payload.indexOf(',');
            if (comma !== -1) {
                const header = payload.slice(5, comma);
                const headerMime = header.split(';')[0];
                if (headerMime) resolvedMime = headerMime;
                payload = payload.slice(comma + 1);
            }
        }
        return new Blob([decodeBase64(payload)], { type: resolvedMime });
    };

    const isQuotaError = (error) => {
        if (!error) return false;
        if (error.name === 'QuotaExceededError' || error.code === 22 || error.code === 1014) return true;
        if (error.cause && isQuotaError(error.cause)) return true;
        return /quota\s*exceeded|exceeded the quota|storage quota/i.test(String(error.message || error));
    };

    const quotaErrorResult = (error) => ({
        code: 'QUOTA_EXCEEDED',
        message: '本地图片存储空间不足（QUOTA_EXCEEDED），历史图片未被删除，请清理浏览器空间或导出备份后重试。' +
            (error?.message ? `（${String(error.message).slice(0, 120)}）` : '')
    });

    // Open without forcing a version bump so existing RPHubDB (version 1) stays compatible.
    const openDatabase = (dbName, storeName) => new Promise((resolve, reject) => {
        const openAtVersion = (version) => {
            const request = version ? indexedDB.open(dbName, version) : indexedDB.open(dbName);
            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName);
            };
            request.onerror = () => reject(request.error || new Error('无法打开本地图片数据库'));
            request.onsuccess = () => {
                const db = request.result;
                if (db.objectStoreNames.contains(storeName)) {
                    db.onversionchange = () => { try { db.close(); } catch (_) { } };
                    resolve(db);
                    return;
                }
                const nextVersion = db.version + 1;
                db.close();
                openAtVersion(nextVersion);
            };
        };
        openAtVersion(0);
    });

    const runIdbRequest = (db, storeName, mode, execute) => new Promise((resolve, reject) => {
        let settled = false;
        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            fn(value);
        };
        let transaction;
        try {
            transaction = db.transaction([storeName], mode);
        } catch (error) {
            finish(reject, error);
            return;
        }
        const store = transaction.objectStore(storeName);
        const request = execute(store);
        if (request) {
            request.onsuccess = () => finish(resolve, request.result);
            request.onerror = (event) => {
                event?.preventDefault?.();
                event?.stopPropagation?.();
                finish(reject, request.error || transaction.error || new Error('IndexedDB 操作失败'));
                try { transaction.abort(); } catch (_) { }
            };
        }
        transaction.oncomplete = () => finish(resolve, request ? request.result : undefined);
        transaction.onabort = () => finish(reject, transaction.error || new Error('IndexedDB 事务已中止'));
        transaction.onerror = (event) => {
            if (transaction.error) {
                event?.preventDefault?.();
                finish(reject, transaction.error);
            }
        };
    });

    const normalizeAdapter = (adapter) => {
        if (!adapter) return null;
        if (adapter instanceof Map) {
            return {
                get: key => adapter.get(key),
                set: (key, value) => { adapter.set(key, value); },
                delete: key => { adapter.delete(key); },
                keys: () => [...adapter.keys()]
            };
        }
        const setFn = adapter.set || adapter.put;
        const deleteFn = adapter.delete || adapter.remove;
        const keysFn = adapter.keys || adapter.list;
        if (typeof adapter.get !== 'function' || typeof setFn !== 'function') {
            throw new Error('storageAdapter 需要提供 get/set(或 put)/delete(或 remove)/keys(或 list) 方法');
        }
        return {
            get: key => adapter.get(key),
            set: (key, value) => setFn.call(adapter, key, value),
            delete: key => deleteFn ? deleteFn.call(adapter, key) : undefined,
            keys: async () => {
                if (typeof keysFn !== 'function') return [];
                const result = await keysFn.call(adapter);
                if (Array.isArray(result)) return result;
                if (result && typeof result[Symbol.iterator] === 'function') return [...result];
                return [];
            }
        };
    };

    const createAssetStore = ({ dbName = 'RPHubDB', storeName = 'store', storageAdapter = null } = {}) => {
        const adapter = normalizeAdapter(storageAdapter);
        let dbPromise = null;

        const getDb = () => {
            if (!dbPromise) {
                if (typeof indexedDB === 'undefined') {
                    return Promise.reject(new Error('当前环境不支持 IndexedDB，请注入 storageAdapter'));
                }
                dbPromise = openDatabase(dbName, storeName).catch(error => {
                    dbPromise = null;
                    throw error;
                });
            }
            return dbPromise;
        };

        const keyOf = (assetId) => {
            const raw = String(assetId || '');
            return raw.startsWith(ASSET_KEY_PREFIX) ? raw : `${ASSET_KEY_PREFIX}${raw}`;
        };
        const stripPrefix = key => String(key).startsWith(ASSET_KEY_PREFIX)
            ? String(key).slice(ASSET_KEY_PREFIX.length)
            : null;

        const putRecord = async (key, record) => {
            if (adapter) {
                await adapter.set(key, record);
                return;
            }
            const db = await getDb();
            await runIdbRequest(db, storeName, 'readwrite', store => store.put(record, key));
        };

        const getRecord = async (key) => {
            if (adapter) return (await adapter.get(key)) || null;
            const db = await getDb();
            return (await runIdbRequest(db, storeName, 'readonly', store => store.get(key))) || null;
        };

        const removeRecord = async (key) => {
            if (adapter) {
                await adapter.delete(key);
                return;
            }
            const db = await getDb();
            await runIdbRequest(db, storeName, 'readwrite', store => store.delete(key));
        };

        const saveBlob = async (blob, meta = {}) => {
            if (!blob || typeof blob !== 'object' || typeof blob.size !== 'number') {
                throw new Error('saveBlob 需要有效的 Blob 对象');
            }
            const assetId = meta.assetId || createAssetId();
            const mimeType = meta.mimeType || blob.type || 'image/png';
            const width = meta.width ?? null;
            const height = meta.height ?? null;
            const byteLength = blob.size;
            const createdAt = meta.createdAt || Date.now();
            // Direct put: let IndexedDB structured-clone Blob natively (no JSON / custom deep clone).
            const record = { blob, mimeType, width, height, byteLength, createdAt };
            try {
                await putRecord(keyOf(assetId), record);
            } catch (error) {
                if (isQuotaError(error)) return quotaErrorResult(error);
                throw error;
            }
            return { assetId, mimeType, width, height, byteLength, createdAt };
        };

        const saveBase64 = async (base64, mimeType, meta = {}) => {
            const blob = base64ToBlob(base64, mimeType);
            return saveBlob(blob, { ...meta, mimeType: meta.mimeType || blob.type || mimeType });
        };

        const getAsset = async (assetId) => {
            if (!assetId) return null;
            const record = await getRecord(keyOf(assetId));
            return record ? { assetId: String(assetId).replace(ASSET_KEY_PREFIX, ''), ...record } : null;
        };

        const deleteAsset = async (assetId) => {
            if (!assetId) return false;
            await removeRecord(keyOf(assetId));
            return true;
        };

        const listAssetIds = async () => {
            let keys = [];
            if (adapter) {
                keys = await adapter.keys();
            } else {
                const db = await getDb();
                keys = await runIdbRequest(db, storeName, 'readonly', store => {
                    if (typeof IDBKeyRange !== 'undefined' && typeof store.getAllKeys === 'function') {
                        return store.getAllKeys(IDBKeyRange.bound(ASSET_KEY_PREFIX, `${ASSET_KEY_PREFIX}\uffff`));
                    }
                    return store.getAllKeys ? store.getAllKeys() : [];
                }) || [];
            }
            return keys.map(stripPrefix).filter(Boolean);
        };

        const cleanupOrphanAssets = async (referencedAssetIds) => {
            const referenced = referencedAssetIds instanceof Set
                ? new Set([...referencedAssetIds].map(String))
                : new Set((referencedAssetIds || []).filter(Boolean).map(String));
            const allIds = await listAssetIds();
            let deleted = 0;
            for (const assetId of allIds) {
                if (referenced.has(assetId)) continue;
                await deleteAsset(assetId);
                deleted++;
            }
            return deleted;
        };

        const getStats = async () => {
            const allIds = await listAssetIds();
            let totalBytes = 0;
            for (const assetId of allIds) {
                const record = await getRecord(keyOf(assetId));
                if (!record) continue;
                const size = Number(record.byteLength ?? record.blob?.size);
                if (Number.isFinite(size) && size > 0) totalBytes += size;
            }
            return { count: allIds.length, totalBytes };
        };

        const exportAsset = async (assetId) => {
            if (!assetId) return null;
            const id = String(assetId);
            const record = await getRecord(keyOf(id));
            if (!record || !record.blob) return null;
            return {
                assetId: id,
                blob: record.blob,
                mimeType: record.mimeType || record.blob.type || 'image/png',
                width: record.width ?? null,
                height: record.height ?? null,
                byteLength: Number(record.byteLength ?? record.blob.size ?? 0),
                createdAt: record.createdAt || Date.now()
            };
        };

        // Import a Blob record under a specific assetId. Existing IDs are kept unless overwrite=true.
        const importAsset = async (assetId, blobOrRecord, meta = {}, options = {}) => {
            const id = String(assetId || meta.assetId || '').trim();
            if (!id || id.length > 200 || /[\\/\0]/.test(id)) throw new Error('无效的 assetId');
            const isRecord = blobOrRecord && typeof blobOrRecord === 'object' && blobOrRecord.blob;
            const blob = isRecord ? blobOrRecord.blob : blobOrRecord;
            if (!blob || typeof blob.size !== 'number') throw new Error('importAsset 需要有效的 Blob 或 Blob 记录');
            if (!options.overwrite) {
                const existing = await getRecord(keyOf(id));
                if (existing) return { assetId: id, imported: false, skipped: true, byteLength: Number(existing.byteLength || 0) };
            }
            const recordMeta = isRecord ? blobOrRecord : {};
            const saved = await saveBlob(blob, {
                ...recordMeta,
                ...meta,
                assetId: id,
                mimeType: meta.mimeType || recordMeta.mimeType || blob.type || 'image/png',
                createdAt: meta.createdAt || recordMeta.createdAt || Date.now()
            });
            if (saved?.code === 'QUOTA_EXCEEDED') {
                throw Object.assign(new Error(saved.message), { code: saved.code });
            }
            return { ...saved, imported: true, skipped: false };
        };

        return {
            saveBlob,
            saveBase64,
            getAsset,
            deleteAsset,
            listAssetIds,
            cleanupOrphanAssets,
            getStats,
            exportAsset,
            exportBlob: exportAsset,
            importAsset,
            importBlob: importAsset
        };
    };

    const createObjectUrlRegistry = (options = {}) => {
        const urlApi = typeof URL !== 'undefined' ? URL : null;
        const createUrl = options.createObjectURL || (blob => urlApi.createObjectURL(blob));
        const revokeUrl = options.revokeObjectURL || (url => urlApi.revokeObjectURL(url));
        const entries = new Map();

        const acquire = (assetId, blob) => {
            if (!assetId) return null;
            const key = String(assetId);
            if (entries.has(key)) {
                const entry = entries.get(key);
                entry.refs += 1;
                return entry.url;
            }
            if (!blob) return null;
            const url = createUrl(blob);
            entries.set(key, { url, refs: 1 });
            return url;
        };

        const release = (assetId) => {
            const key = String(assetId || '');
            if (!entries.has(key)) return false;
            const entry = entries.get(key);
            entry.refs -= 1;
            if (entry.refs <= 0) {
                entries.delete(key);
                try { revokeUrl(entry.url); } catch (_) { }
            }
            return true;
        };

        const revokeAll = () => {
            for (const entry of entries.values()) {
                try { revokeUrl(entry.url); } catch (_) { }
            }
            entries.clear();
        };

        return {
            acquire,
            release,
            revokeAll,
            get size() { return entries.size; }
        };
    };

    return {
        ASSET_KEY_PREFIX,
        createAssetId,
        base64ToBlob,
        createAssetStore,
        createObjectUrlRegistry
    };
});
