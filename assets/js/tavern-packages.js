// The host and offline fallback ship with RP-Hub. Only an explicit action contacts GitHub.
(function () {
    const bundled = window.RPHubEnhancedPackage;
    const repo = 'N0VI028/JS-Slash-Runner';
    const gitId = /^[0-9a-f]{40}$/;
    const digestId = /^[0-9a-f]{64}$/;
    const { getStoredValue, deleteStoredValue, commitBackup } = window.RPHubStorage;
    const recordKey = 'rphub_tavern_runtime';
    const slot = digest => `tavern_runtime_${digest}`;
    // A site catalog updates the RP-Hub host, independently of original helper updates.
    const source = /^https?:$/.test(location.protocol) && !window.Capacitor?.isNativePlatform?.()
        && document.querySelector('meta[name="rphub-tavern-updates"]')?.content === 'site'
        ? new URL('tavern-runtime/', location.href).href : '';
    const version = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
    const newer = (a, b) => {
        const parts = b.split('.').map(Number);
        const delta = a.split('.').map((v, i) => Number(v) - parts[i]);
        return (delta.find(Boolean) || 0) > 0;
    };
    function validate(meta) {
        if (!meta || meta.format !== 2 || !version.test(meta.version) || !version.test(meta.tavern)
            || !version.test(meta.helper) || !digestId.test(meta.sha256)
            || meta.file !== `rp-tavern-${meta.sha256.slice(0, 12)}.rptavern`
            || !Number.isSafeInteger(meta.size) || meta.size <= 0 || meta.size > 16000000
            || !Number.isSafeInteger(meta.unpacked) || meta.unpacked <= 0 || meta.unpacked > 48000000) {
            throw Error('增强包清单格式或版本不受支持');
        }
        const { format, version: release, tavern, helper, sha256, file, size, unpacked } = meta;
        const result = { format, version: release, tavern, helper, sha256, file, size, unpacked };
        if (meta.revision != null || meta.entryHash != null) {
            if (!gitId.test(meta.revision) || !digestId.test(meta.entryHash)) throw Error('助手修订信息无效');
            Object.assign(result, { revision: meta.revision, entryHash: meta.entryHash });
        }
        return result;
    }
    function readRecord() {
        try {
            const item = JSON.parse(localStorage.getItem(recordKey));
            // Old combined runtimes are never executed or granted access by this build.
            if (item?.meta?.format === 1 && /^[0-9a-f]{64}$/.test(item.meta.sha256)) {
                return { meta: null, enabled: false, obsolete: item.meta.sha256 };
            }
            const meta = validate(item.meta);
            let previous;
            try {
                if (item.previous && item.previous.sha256 !== meta.sha256) previous = validate(item.previous);
            } catch { /* A malformed backup must not hide a valid active version. */ }
            return { meta, previous, enabled: item.enabled === true, id: item.id };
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
    async function bundledBytes() {
        const script = document.createElement('script');
        script.src = `assets/tavern-helper/enhanced-payload.js?v=${bundled.sha256}`;
        try {
            await new Promise((resolve, reject) => {
                script.onload = resolve;
                script.onerror = () => reject(Error('无法读取内置增强包'));
                document.head.append(script);
            });
            if (script.packageBytes?.length !== 4 * Math.ceil(bundled.size / 3)) throw Error('内置增强包大小不符');
            return new Blob([Uint8Array.from(atob(script.packageBytes), char => char.charCodeAt(0))]);
        } finally { script.remove(); }
    }
    async function request(url, limit, progress) {
        const response = await fetch(url, { redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
            cache: 'no-store', signal: AbortSignal.timeout(30000) }).catch(() => {
            throw Error('连接更新源失败，请检查网络后重试');
        });
        if (!response.ok || !response.body) throw Error(`更新源请求失败（HTTP ${response.status}）`);
        return read(response.body, limit, progress);
    }
    function download(file, limit, progress) {
        if (!source) throw Error('未配置独立更新源');
        return request(source + file, limit, progress);
    }
    async function digest(blob, algorithm) {
        const hash = await crypto.subtle.digest(algorithm, await blob.arrayBuffer());
        return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    }
    const sha256 = blob => digest(blob, 'SHA-256');
    async function repositoryInfo(installedRevision) {
        const api = async path => JSON.parse(await (await request(`https://api.github.com/repos/${repo}/${path}`, 2000000)).text());
        const { commit } = await api('branches/main');
        const revision = commit?.sha, treeId = commit?.commit?.tree?.sha;
        if (!gitId.test(revision) || !gitId.test(treeId)) throw Error('无法确认助手原仓库提交');
        if (revision === installedRevision) return null;
        const tree = await api(`git/trees/${treeId}?recursive=1`);
        if (tree.sha !== treeId || tree.truncated || !Array.isArray(tree.tree)) throw Error('原仓库文件清单不完整');
        const file = async (path, limit) => {
            const item = tree.tree.find(row => row.path === path);
            if (item?.type !== 'blob' || !gitId.test(item.sha) || !Number.isSafeInteger(item.size)
                || item.size <= 0 || item.size > limit) throw Error(`原仓库文件不受支持：${path}`);
            const blob = await request(`https://raw.githubusercontent.com/${repo}/${revision}/${path}`, item.size);
            // Match Git's object ID to the pinned tree, then use SHA-256 for the local package.
            if (blob.size !== item.size || await digest(new Blob([`blob ${blob.size}\0`, blob]), 'SHA-1') !== item.sha) {
                throw Error(`原仓库文件校验失败：${path}`);
            }
            return blob;
        };
        const manifest = JSON.parse(await (await file('manifest.json', 32768)).text());
        if (!version.test(manifest.version) || manifest.js !== 'dist/index.js'
            || manifest.hooks?.activate !== 'activateTauriTavernChatSurface'
            || !Array.isArray(manifest.requires) || manifest.requires.length
            || !version.test(manifest.minimum_client_version) || newer(manifest.minimum_client_version, bundled.tavern)) {
            throw Error('原版助手的入口或宿主要求已变更，暂不兼容');
        }
        return { revision, helper: manifest.version, file };
    }
    async function packageEntry(base, revision, helper, entry, entryHash) {
        const notices = `JS-Slash-Runner ${helper}: https://github.com/${repo}/tree/${revision}\n`
            + `dist/index.js SHA-256: ${entryHash}\nLocal module bindings and offline Vue loader by RP-Hub.\n`
            + `The following notices cover the local host and its bundled fallback.\n\n${base.notices}`;
        const raw = new Blob([JSON.stringify({ ...base, revision, helper, entry, notices })]);
        if (!window.CompressionStream) throw Error('当前浏览器不支持保存助手更新');
        const blob = await read(raw.stream().pipeThrough(new CompressionStream('gzip')), 16000000);
        const hash = await sha256(blob);
        const meta = validate({ ...bundled, revision, helper, entryHash, size: blob.size, unpacked: raw.size,
            sha256: hash, file: `rp-tavern-${hash.slice(0, 12)}.rptavern` });
        return { blob, meta };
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
        if (pkg.revision !== meta.revision || (meta.revision && (typeof pkg.entry !== 'string'
            || await sha256(new Blob([pkg.entry])) !== meta.entryHash))) throw Error('助手入口校验失败');
        return pkg;
    }
    window.useTavernPackage = ({ probe, toast, operation, locked }) => {
        const { ref, computed, reactive, onBeforeUnmount } = Vue;
        const record = ref(readRecord()), latest = ref(validate(bundled));
        const current = computed(() => record.value.meta);
        const previous = computed(() => record.value.previous);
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
        function guard(before) {
            const saved = readRecord();
            if (locked() || record.value !== before || saved.id !== before.id
                || saved.meta?.sha256 !== before.meta?.sha256 || saved.enabled !== before.enabled) {
                throw Error('安装环境已改变，请重试');
            }
        }
        async function discard(hash) {
            const saved = readRecord();
            if (hash && hash !== saved.meta?.sha256 && hash !== saved.previous?.sha256) {
                await deleteStoredValue(slot(hash)).catch(() => toast('旧版缓存未能清理', 'warning'));
            }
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
        const check = () => run(async () => {
            progress.value = '正在检查版本';
            const meta = validate(JSON.parse(await (await download('catalog.json', 4096)).text()));
            if (newer(meta.version, latest.value.version)) latest.value = meta;
            toast(current.value && !newer(latest.value.version, current.value.version) ? '已是当前版本' : '有可用的增强包', 'info');
        });
        const readPackage = async meta => {
            if (!meta) throw Error('未安装增强包');
            return unpack(await getStoredValue(slot(meta.sha256)), meta);
        };
        async function activate(before, meta, blob, fallback) {
            progress.value = '正在验证核心、命令与交互面板';
            await probe(await unpack(blob, meta));
            guard(before);
            let backup = before.meta;
            if (backup) {
                try {
                    if (backup.sha256 === meta.sha256) backup = before.previous;
                    else await readPackage(backup);
                } catch { backup = before.previous; }
            }
            const writes = [[slot(meta.sha256), blob.slice()]];
            if (!backup && fallback && bundled.sha256 !== meta.sha256) {
                await probe(await unpack(fallback, bundled));
                backup = validate(bundled);
                writes.push([slot(backup.sha256), fallback]);
            }
            if (backup?.sha256 === meta.sha256) backup = undefined;
            guard(before);
            // Neither an interrupted write nor a failed pointer change can remove the active slot.
            await commitBackup(writes);
            try {
                guard(before);
                await readPackage(meta);
                guard(before);
                save({ meta, previous: backup, enabled: false, id: crypto.randomUUID() });
            } catch (failure) {
                await discard(meta.sha256);
                if (fallback) await discard(bundled.sha256);
                throw failure;
            }
            await discard(before.obsolete || before.meta?.sha256);
            await discard(before.previous?.sha256);
            toast('已通过自检，请开启增强环境并授权角色卡', 'success');
        }
        const upstream = () => run(async () => {
            const before = record.value, prior = before.meta;
            if (!crypto.subtle) throw Error('请在本地文件或 HTTPS 环境安装');
            if (prior && newer(prior.version, bundled.version)) throw Error('请先更新 RP-Hub 客户端，避免降级宿主');
            progress.value = '正在检查酒馆助手原仓库';
            const installed = prior?.version === bundled.version && await readPackage(prior).catch(() => null);
            const info = await repositoryInfo(installed?.revision);
            guard(before);
            if (!info) return toast('已是原仓库当前版本', 'info');
            const { revision, helper, file } = info;
            if (prior && newer(prior.helper, helper)) throw Error('原仓库助手版本低于已安装版本');
            const license = await file('LICENSE', 65536);
            if (await sha256(new Blob([(await license.text()).replace(/\r\n/g, '\n')])) !== bundled.licenseHash) {
                throw Error('助手许可已变更，待核实后再更新');
            }
            progress.value = `正在读取酒馆助手 ${helper} · ${revision.slice(0, 8)}`;
            const entry = await file('dist/index.js', 6000000);
            const entryHash = await sha256(entry);
            guard(before);
            if (installed && prior.entryHash === entryHash && prior.helper === helper) {
                return toast('已是原仓库当前版本', 'info');
            }
            if (!window.confirm(`${prior ? '更新' : '安装'}酒馆助手 ${helper} · ${revision.slice(0, 8)}？\n`
                + `来源：GitHub ${repo}\n将在隔离环境中试运行第三方代码，不传入聊天数据。`
                + '通过后需重新开启和授权。仅在信任该来源时继续。')) return;
            progress.value = '正在加载本地兼容层';
            const local = await bundledBytes();
            const base = await unpack(local, bundled);
            if (entryHash === bundled.entryHash && helper === bundled.helper) {
                return activate(before, validate(bundled), local);
            }
            const candidate = await packageEntry(base, revision, helper, await entry.text(), entryHash);
            await activate(before, candidate.meta, candidate.blob, local);
        });
        const install = file => run(async () => {
            const before = record.value, prior = current.value;
            let meta = latest.value;
            if (!crypto.subtle) throw Error('请在本地文件或 HTTPS 环境安装');
            if (file) {
                if (file.size > 16000000) throw Error('增强包超过允许大小');
                const digest = await sha256(file);
                meta = [meta, bundled, prior].find(m => m?.sha256 === digest);
                if (!meta) throw Error('不是当前版本可验证的增强包，请核对文件');
            }
            if (prior && newer(prior.version, meta.version)) throw Error('不能安装旧版增强包');
            if (!window.confirm(`安装增强兼容环境 ${meta.version}？\n酒馆助手 ${meta.helper} · RP-Hub 兼容层\n安装后需单独开启和授权。`)) return;
            progress.value = '正在读取增强包';
            const blob = file || (meta.sha256 === bundled.sha256 ? await bundledBytes() : await download(meta.file, meta.size, n => {
                progress.value = `下载中 ${Math.floor(n / meta.size * 100)}%`;
            }));
            await activate(before, meta, blob);
        });
        async function restore(before, automatic) {
            const meta = before.previous;
            if (!meta) return;
            if (!automatic && !window.confirm(`回退到助手 ${meta.helper} · ${meta.revision?.slice(0, 8) || meta.version}？\n`
                + '回退后需重新开启和授权，聊天和会话变量不变。')) return;
            progress.value = '正在验证上一版';
            await probe(await readPackage(meta));
            guard(before);
            save({ meta, enabled: false, id: crypto.randomUUID() });
            await discard(before.meta.sha256);
            toast(`${automatic ? '当前版本不可用，' : ''}已回退至上一版，请重新开启并授权`, 'info');
        }
        const rollback = () => run(() => restore(record.value, false));
        const recover = id => run(async () => {
            const before = record.value;
            if (!before.previous || before.id !== id || !before.enabled) return;
            // Card errors are not evidence of a broken runtime. Reproduce without user data first.
            try { await probe(await readPackage(before.meta)); }
            catch { await restore(before, true); }
        });
        const uninstall = () => run(async () => {
            const before = record.value, meta = before.meta;
            if (!meta || !window.confirm('卸载增强包？保留聊天、变量、会话世界书和轻量运行包。')) return;
            guard(before);
            await deleteStoredValue(slot(meta.sha256));
            if (readRecord().id !== before.id) return;
            localStorage.removeItem(recordKey);
            record.value = readRecord();
            await discard(before.previous?.sha256);
        });
        const toggle = () => run(() => {
            guard(record.value);
            if (current.value) save({ ...record.value, enabled: !enabled.value });
        });
        const notice = ref(null);
        async function notices(dialog, installed = false) {
            const view = reactive({ title: installed ? '增强包许可' : '来源与许可', text: '正在读取许可…' });
            notice.value = view;
            await Vue.nextTick();
            if (!dialog.isConnected || notice.value !== view) return;
            dialog.showModal();
            try {
                if (installed) {
                    view.text = (await readPackage(current.value)).notices;
                    view.downloadable = !window.Capacitor?.isNativePlatform?.();
                } else if (location.protocol === 'file:') {
                    // Local files cannot fetch sibling text files. Read the same notices without installing the package.
                    view.text = (await unpack(await bundledBytes(), bundled)).notices;
                } else {
                    const response = await fetch('assets/tavern-helper/ENHANCED-NOTICES.txt');
                    if (!response.ok) throw Error('无法读取许可');
                    view.text = await response.text();
                }
            } catch {
                view.text = '无法读取许可，请关闭后重试。';
            }
        }
        function downloadNotices() {
            const url = URL.createObjectURL(new Blob([notice.value.text], { type: 'text/plain;charset=utf-8' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = 'Tavern-Runtime-NOTICES.txt';
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
        }
        const ui = reactive({ current, previous, upstream, rollback, enabled, id: computed(() => record.value.id),
            latest, progress, error, check, install, toggle, uninstall, notice, notices, downloadNotices,
            separateUpdates: !!source, obsolete: computed(() => !!record.value.obsolete),
            update: computed(() => current.value && newer(latest.value.version, current.value.version)) });
        return { ui, load: () => readPackage(current.value), recover };
    };
})();
