// Read-only migration from the original RP-Hub cloud service; local backups live in local-backup.js.
(function () {
    const apiUrl = (document.querySelector('meta[name="rphub-update-api"]')?.content || '').trim().replace(/\/+$/, '');
    const getLocal = () => {
        const local = window.RPHubLocalBackup;
        if (!local) throw new Error('本地备份组件未加载，请刷新页面后重试');
        return local;
    };

    const requireValid = valid => {
        if (!valid) throw new Error('备份格式不正确或数据不完整，请检查备份文件。');
    };

    const format = 'rp-hub-local-backup';
    const validate = snapshot => getLocal().validate(snapshot);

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

    const useBackup = (options) => getLocal().useBackup({ ...options, readCloud, apiUrl });

    const buildZipBackup = options => getLocal().buildZipBackup(options);
    const inspectZipBackup = (buffer, options) => getLocal().inspectZipBackup(buffer, options);
    const collectSnapshotAssetIds = snapshot => getLocal().collectSnapshotAssetIds(snapshot);
    const collectLocalReferencedAssetIds = options => getLocal().collectLocalReferencedAssetIds(options);
    const planOrphanCleanup = options => getLocal().planOrphanCleanup(options);
    const executeOrphanCleanup = options => getLocal().executeOrphanCleanup(options);
    const withImageAssetLock = (key, fn) => getLocal().withImageAssetLock(key, fn);

    window.RPHubCloudBackup = Object.freeze({
        useBackup,
        buildZipBackup,
        inspectZipBackup,
        collectSnapshotAssetIds,
        collectLocalReferencedAssetIds,
        planOrphanCleanup,
        executeOrphanCleanup,
        withImageAssetLock,
        get ZIP_LIMITS() { return getLocal().ZIP_LIMITS; }
    });
})();
