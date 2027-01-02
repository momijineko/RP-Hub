// Android only. Keep account access, runtime management and Python inside the native plugin.
(function (root) {
    'use strict';

    const MODEL = 'Animagine XL 4.0';
    const PREFS = 'rphub.android.colab.image.v1';
    const sizes = [
        { value: '768x768', label: '方图 · 768 × 768' },
        { value: '640x960', label: '竖图 · 640 × 960' },
        { value: '960x640', label: '横图 · 960 × 640' }
    ];
    const stages = {
        idle: '未启动', auth: '等待 Google 授权', account: '正在核对账号', balance: '正在查询余额',
        spec: '正在检查可用 GPU', mcp: '正在检查执行接口', choose: '请选择 GPU 并确认',
        start: '正在启动', create: '正在申请 GPU', boot: '正在检查显卡与依赖', transfer: '正在测试文件回传',
        download: '正在下载模型 · 6.94 GB', verify: '正在校验 18 个文件', load: '正在加载模型',
        ready: '可以生图', draw: '正在生成图片', fetch: '正在接收并校验原图',
        stopping: '正在停止任务', release: '正在释放并核对', released: '已确认释放', pending: '释放尚未确认'
    };
    const accountLabels = {
        none: '', restoring: '正在恢复 Google 账号', linked: '已连接上次的 Google 账号',
        reauthorize: '请重新检查 Google 授权', forgetting: '正在移除本机账号记录',
        storageError: '本机账号记录不可用，请移除记录或重新选择账号。'
    };
    const messages = {
        ACCOUNT_CHANGED: 'Google 返回的账号与上次不同，请切换账号并重新确认。',
        PLAY_SERVICES: '需要可用的 Google Play 服务，请检查安装或更新。',
        WEBVIEW: '请更新 Android 系统 WebView 后重试。',
        GOOGLE_10: '请检查 Google 账号权限和 APK 的 OAuth 登记。',
        GOOGLE_17: 'Google 授权服务暂时不可用，请更新 Play 服务后重试。',
        NO_GPU: '此账号暂无可申请的 GPU。', NO_BALANCE: '未能核对计算单元余额，未启动 GPU。',
        ZERO_BALANCE: '此账号暂时没有可用计算单元。', WRONG_ACCOUNT: '请使用上次启动 GPU 的 Google 账号重试释放。',
        NO_CAPACITY_OR_QUOTA: '所选机型暂时缺货或额度不足，请稍后重试。',
        CHECK_EXPIRED: '本次检查已过期，请重新选择账号。', TIME_LIMIT: '已达到运行时限，正在结束会话。',
        WRONG_SPEC: '实际显卡与选择不符，已停止生图。', GPU: '未识别到请求的显卡，已停止生图。',
        RESOURCE_EXHAUSTED: '已达到 Google 的使用限制，请稍后再试。', HTTP_429: 'Google 暂时限制了请求，请稍后再试。',
        OP_PENDING: 'Google 仍在处理申请，请稍后重试释放。', CREATE_UNCERTAIN: '未能确认是否已创建 GPU，请稍后重试释放。',
        JOURNAL: '无法读写本机的释放记录，请检查存储空间，并到 Colab 核对会话。',
        QUEUE_FULL: 'Colab 队列已满，请稍后再试。', NOT_READY: '请在生图设置中先启动 Colab，等模型就绪后重试。',
        BAD_INPUT: '请检查提示词长度和种子。', BAD_SIZE: '不支持此图片尺寸。',
        CANCELLED: '已取消', BUSY: '请先检查当前 Colab 会话。',
        START_SERVICE: '请保持应用在前台后重试。', FOREGROUND: '无法启动后台任务，请检查系统限制。',
        MODEL_DIGEST: '模型校验失败，已停止加载。', FILE_DIGEST: '回传文件校验失败，已丢弃。',
        IMAGE_METADATA: '图片信息与请求不符，已丢弃。'
    };
    function explain(code) {
        if (!code) return '';
        if (Object.hasOwn(messages, code)) return messages[code];
        if (/^(HTTP_40[13]|SCOPE_MISSING|NO_TOKEN|UNAUTHENTICATED|PERMISSION_DENIED)$/.test(code)) {
            return '请检查 Google 账号和 Colab 授权。';
        }
        if (/^(NETWORK|TLS|DNS|TIMEOUT)$/.test(code)) return '无法连接 Colab，请检查网络后重试。';
        return 'Colab 操作失败' + (/^[A-Za-z0-9_]{1,60}$/.test(code) ? '（' + code + '）' : '');
    }

    function getPlugin(cap) {
        if (!cap?.isNativePlatform?.() || cap.getPlatform?.() !== 'android' || root.top !== root.self) return null;
        const plugin = cap.Plugins?.RPHubColab;
        return typeof plugin?.getStatus === 'function' ? plugin : null;
    }

    function create({ assets, notify }) {
        const plugin = getPlugin(root.Capacitor);
        let stored;
        if (plugin) {
            try { stored = JSON.parse(root.localStorage.getItem(PREFS)); } catch (_) { /* New device. */ }
        }
        const prefs = root.Vue.reactive({
            mode: stored?.mode === 'colab' ? 'colab' : 'online',
            size: sizes.some(s => s.value === stored?.size) ? stored.size : sizes[0].value,
            seed: /^\d{1,10}$/.test(stored?.seed) ? String(stored.seed) : '',
            negative: typeof stored?.negative === 'string' ? stored.negative.slice(0, 2048)
                : 'lowres, text, signature, watermark, worst quality, low quality, blurry'
        });
        const ui = root.Vue.reactive({
            available: Boolean(plugin), prefs, sizes, model: MODEL, expanded: prefs.mode === 'colab',
            stage: 'idle', active: false, canRelease: false, ready: false, label: stages.idle,
            error: '', gpu: '', count: 0, choosing: false, accountLabel: '',
            accountBusy: false, remembered: false, connectLabel: '选择 Google 账号并检查 GPU'
        });
        let session = '';
        let listener;
        let disposed = false;
        let version = 0;
        let pendingChoice;
        let sequence = 0;
        const pending = new Map();
        function apply(status) {
            if (!status || disposed) return;
            version++;
            const previous = ui.stage;
            session = status.session || '';
            const stage = status.stage;
            const account = status.account || 'none';
            const accountBusy = account === 'restoring' || account === 'forgetting';
            const accountLabel = accountLabels[account] || '';
            Object.assign(ui, {
                accountLabel, accountBusy, remembered: !accountBusy && account !== 'none',
                connectLabel: accountBusy ? accountLabel : stage === 'pending' ? '用原账号重试释放'
                    : account === 'linked' ? '用上次的账号检查 GPU'
                        : account === 'reauthorize' ? '重新授权并检查 GPU' : '选择 Google 账号并检查 GPU',
                stage, gpu: status.gpu || '', label: stages[stage] || '正在处理',
                ready: Boolean(session), active: Boolean(status.active), canRelease: Boolean(status.canRelease),
                count: status.count || 0, error: explain(status.error)
            });
            if (stage === 'pending' || ui.active || ui.error) ui.expanded = true;
            if (stage === 'pending' && previous !== stage) notify('Colab 释放尚未确认，请在生图设置中用原账号重试释放。', 'warning', 8000);
            if (stage === 'ready' && previous === 'load') notify('Colab 已就绪，可以开始生图', 'success');
            if (stage === 'released' && previous !== stage) notify('Colab GPU 已释放', 'info');
            let position = 0;
            for (const progress of pending.values()) {
                position++;
                progress?.(position === 1 ? { status: 'running', colabStage: ui.label }
                    : { status: 'queued', queuePosition: position, queuedCount: pending.size });
            }
        }
        async function action(method, args) {
            if (!plugin || disposed) return;
            const before = version;
            try {
                const status = await plugin[method](args);
                if (before === version) apply(status);
            } catch (error) {
                if (before === version) ui.error = explain(error?.code || 'BRIDGE');
            }
        }
        function refresh() {
            if (!root.document.hidden) void action('getStatus');
        }
        if (plugin) {
            root.Vue.watch(prefs, () => {
                if (prefs.mode === 'colab') ui.expanded = true;
                try { root.localStorage.setItem(PREFS, JSON.stringify(prefs)); }
                catch (_) { notify('无法保存本机生图偏好', 'warning'); }
            }, { flush: 'sync' });
            listener = plugin.addListener('status', apply);
            root.document.addEventListener('visibilitychange', refresh);
            void action('getStatus');
        }

        // A separate driver registry prevents custom online providers from routing into Colab.
        const driver = {
            async generate({ prompt, size, signal, params, onProgress }) {
                if (!plugin || !params.session || params.session !== session) throw new Error(messages.NOT_READY);
                if (!String(prompt || '').trim() || prompt.length > 4096 || !Number.isInteger(params.seed)
                    || params.seed < 0 || params.seed > 4294967295) throw new Error(messages.BAD_INPUT);
                if (signal.aborted) throw new Error(messages.CANCELLED);
                const requestId = 'image-' + Date.now() + '-' + (++sequence);
                const task = { requestId, session: params.session };
                const cancel = () => { plugin.cancel(task).catch(() => {}); };
                signal.addEventListener('abort', cancel, { once: true });
                pending.set(requestId, onProgress);
                try {
                    const response = await plugin.generate({
                        ...task, prompt, negative: params.negative, size, seed: params.seed
                    });
                    if (signal.aborted) throw new Error(messages.CANCELLED);
                    if (!response?.png || response.width + 'x' + response.height !== size) {
                        throw Object.assign(new Error(), { code: 'IMAGE_METADATA' });
                    }
                    const bytes = Uint8Array.from(atob(response.png), c => c.charCodeAt(0));
                    return {
                        status: 'done', blob: new Blob([bytes], { type: 'image/png' }),
                        width: response.width, height: response.height
                    };
                } catch (error) {
                    throw new Error(signal.aborted ? messages.CANCELLED : explain(error?.code || 'BRIDGE'));
                } finally {
                    signal.removeEventListener('abort', cancel);
                    pending.delete(requestId);
                }
            }
        };
        const service = plugin && root.RPHubImageGeneration.createImageGenerationService({
            drivers: { colab: driver }, providers: {}, assets
        });

        const snapshot = () => ({
            providerId: 'colab', model: MODEL, size: prefs.size,
            params: {
                session, negative: prefs.negative,
                seed: prefs.seed === '' ? root.crypto.getRandomValues(new Uint32Array(1))[0]
                    : /^\d{1,10}$/.test(prefs.seed) ? Number(prefs.seed) : NaN
            }
        });
        function generate(config, request) {
            if (!service || !config.params.session) return Promise.resolve({ status: 'failed', error: messages.NOT_READY });
            return service.generate({
                ...request, providerId: 'colab', snapshot: config, model: MODEL, size: config.size,
                timeoutMs: 10 * 60 * 1000
            });
        }
        function choose() {
            if (!plugin) return Promise.resolve('online');
            if (pendingChoice) return Promise.resolve(null);
            ui.choosing = true;
            return new Promise(resolve => { pendingChoice = resolve; });
        }
        function decide(mode) {
            ui.choosing = false;
            pendingChoice?.(mode);
            pendingChoice = null;
        }
        function dispose() {
            disposed = true;
            decide(null);
            root.document.removeEventListener('visibilitychange', refresh);
            if (listener) Promise.resolve(listener).then(handle => handle?.remove()).catch(() => {});
        }
        return {
            ui, snapshot, generate, choose, decide, dispose,
            connect: () => action(ui.stage === 'pending' ? 'recover' : 'connect'),
            switchAccount: () => action(ui.stage === 'pending' ? 'recover' : 'connect', { switchAccount: true }),
            forgetAccount: () => action('forgetAccount'),
            release: () => action('release')
        };
    }
    root.RPHubColabImage = { create };
})(typeof window !== 'undefined' ? window : globalThis);
