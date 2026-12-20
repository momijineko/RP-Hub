// The catalog lives outside assets/ so Capacitor never includes the enhanced payload.
(function () {
    const bundled = window.RPHubEnhancedPackage;
    const { getStoredValue, deleteStoredValue, commitBackup } = window.RPHubStorage;
    const recordKey = 'rphub_tavern_runtime';
    const slot = digest => `tavern_runtime_${digest}`;
    const published = 'https://raw.githubusercontent.com/momijineko/RP-Hub/tavern-runtime/';
    const sources = [published];
    if (/^https?:$/.test(location.protocol) && !window.Capacitor?.isNativePlatform?.()) {
        sources.unshift(new URL('tavern-runtime/', document.baseURI).href);
    }
    const version = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
    const newer = (a, b) => {
        const parts = b.split('.').map(Number);
        const delta = a.split('.').map((v, i) => Number(v) - parts[i]);
        return (delta.find(Boolean) || 0) > 0;
    };
    function validate(meta) {
        if (!meta || meta.format !== 1 || !version.test(meta.version) || !version.test(meta.tavern)
            || !version.test(meta.helper) || !/^[0-9a-f]{64}$/.test(meta.sha256)
            || meta.file !== `rp-tavern-${meta.sha256.slice(0, 12)}.rptavern`
            || !Number.isSafeInteger(meta.size) || meta.size <= 0 || meta.size > 16000000
            || !Number.isSafeInteger(meta.unpacked) || meta.unpacked <= 0 || meta.unpacked > 48000000) {
            throw Error('增强包清单格式或版本不受支持');
        }
        const { format, version: release, tavern, helper, sha256, file, size, unpacked } = meta;
        return { format, version: release, tavern, helper, sha256, file, size, unpacked };
    }
    function readRecord() {
        try {
            const item = JSON.parse(localStorage.getItem(recordKey));
            return { meta: validate(item.meta), enabled: item.enabled === true, id: item.id };
        } catch { return { meta: null, enabled: false }; }
    }
    async function read(stream, limit, progress) {
        const reader = stream.getReader(), chunks = [];
        let size = 0;
        while (true) {
            const next = await reader.read();
            if (next.done) break;
            size += next.value.byteLength;
            if (size > limit) {
                await reader.cancel();
                throw Error('增强包超过允许大小');
            }
            chunks.push(next.value);
            progress?.(size);
        }
        return new Blob(chunks);
    }
    async function download(url, limit, progress) {
        const response = await fetch(url, { redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
            cache: 'no-store', signal: AbortSignal.timeout(30000) });
        if (!response.ok || !response.body) throw Error('下载失败');
        return read(response.body, limit, progress);
    }
    async function sha256(blob) {
        const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
        return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    }
    async function unpack(blob, meta) {
        if (!(blob instanceof Blob) || blob.size !== meta.size || await sha256(blob) !== meta.sha256) {
            throw Error('增强包校验失败');
        }
        if (!window.DecompressionStream) throw Error('当前浏览器不支持解压增强包');
        const raw = await read(blob.stream().pipeThrough(new DecompressionStream('gzip')), meta.unpacked);
        if (raw.size !== meta.unpacked) throw Error('增强包不完整');
        const pkg = JSON.parse(await raw.text());
        if (pkg.format !== meta.format || pkg.helper !== meta.helper || pkg.tavern !== meta.tavern
            || typeof pkg.code !== 'string' || !pkg.code || typeof pkg.notices !== 'string') {
            throw Error('增强包版本不匹配');
        }
        return pkg;
    }
    window.useTavernPackage = ({ probe, toast, operation, locked }) => {
        const { ref, computed, reactive, onBeforeUnmount } = Vue;
        const record = ref(readRecord()), latest = ref(validate(bundled));
        const current = computed(() => record.value.meta);
        const enabled = computed(() => !!current.value && record.value.enabled);
        const progress = ref(''), error = ref('');
        const onStorage = event => {
            if (event.key === recordKey || event.key === null) record.value = readRecord();
        };
        window.addEventListener('storage', onStorage);
        onBeforeUnmount(() => window.removeEventListener('storage', onStorage));
        function save(next) {
            localStorage.setItem(recordKey, JSON.stringify(next));
            record.value = next;
        }
        const run = task => operation(async () => {
            if (locked()) return;
            error.value = '';
            try { await task(); }
            catch (failure) {
                error.value = `${failure.message || '操作失败'}${current.value ? '，已保留原包' : ''}`;
                toast(error.value, 'error');
            } finally { progress.value = ''; }
        });
        async function request(file, limit, onProgress) {
            for (const base of sources) {
                try {
                    const blob = await download(base + file, limit, onProgress);
                    if (file === 'catalog.json') return validate(JSON.parse(await blob.text()));
                    return blob;
                } catch { /* The native app and file:// have no colocated web package. */ }
            }
            throw Error('暂时无法下载，请重试或导入本地增强包');
        }
        const check = () => run(async () => {
            progress.value = '正在检查版本';
            const meta = await request('catalog.json', 4096);
            if (newer(meta.version, latest.value.version)) latest.value = meta;
            toast(current.value && !newer(latest.value.version, current.value.version) ? '已是当前版本' : '有可用的增强包', 'info');
        });
        const load = async () => {
            const meta = current.value;
            if (!meta) throw Error('未安装增强包');
            return unpack(await getStoredValue(slot(meta.sha256)), meta);
        };
        const install = file => run(async () => {
            const prior = current.value;
            let meta = latest.value;
            if (!crypto.subtle) throw Error('请在本地文件或 HTTPS 环境安装');
            if (file) {
                if (file.size > 16000000) throw Error('增强包超过允许大小');
                const digest = await sha256(file);
                meta = [meta, bundled, prior].find(m => m?.sha256 === digest);
                if (!meta) throw Error('不是已验证的增强包，请先检查更新或核对文件');
            }
            if (prior && newer(prior.version, meta.version)) throw Error('不能安装旧版增强包');
            if (!window.confirm(`安装酒馆增强包 ${meta.version}？\n酒馆助手 ${meta.helper} · SillyTavern ${meta.tavern}\n安装后需单独开启和授权。`)) return;
            const blob = file || await request(meta.file, meta.size, n => {
                progress.value = `下载中 ${Math.floor(n / meta.size * 100)}%`;
            });
            progress.value = '正在校验与试运行';
            const pkg = await unpack(blob, meta);
            await probe(pkg);
            if (locked() || current.value !== prior) throw Error('安装环境已改变，请重试');
            // Write the verified bytes to a new key first. Flip the active pointer only after commit.
            const key = slot(meta.sha256);
            await commitBackup([[key, blob.slice()]]);
            try {
                if (locked() || current.value !== prior) throw Error('安装环境已改变，请重试');
                save({ meta, enabled: false, id: crypto.randomUUID() });
            } catch (failure) {
                if (prior?.sha256 !== meta.sha256) await deleteStoredValue(key);
                throw failure;
            }
            if (prior && prior.sha256 !== meta.sha256) await deleteStoredValue(slot(prior.sha256)).catch(() => {});
            toast('增强包已安装，默认关闭', 'success');
        });
        const uninstall = () => run(async () => {
            const meta = current.value;
            if (!meta || !window.confirm('卸载增强包？保留聊天、变量、会话世界书和轻量运行包。')) return;
            await deleteStoredValue(slot(meta.sha256));
            localStorage.removeItem(recordKey);
            record.value = readRecord();
        });
        const toggle = () => run(() => {
            if (current.value) save({ ...record.value, enabled: !enabled.value });
        });
        const notices = () => run(async () => {
            const url = URL.createObjectURL(new Blob([(await load()).notices], { type: 'text/plain;charset=utf-8' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = 'Tavern-Runtime-NOTICES.txt';
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
        });
        const ui = reactive({ current, enabled, id: computed(() => record.value.id), latest, progress, error, check, install, toggle, uninstall, notices,
            update: computed(() => current.value && newer(latest.value.version, current.value.version)) });
        return { ui, load };
    };
})();
