// Optional local package. Card code and downloaded HTML never run in the application window.
(function () {
    const { computed, ref, shallowRef, reactive, watch, onBeforeUnmount } = Vue;
    const { playableGreetings, hasHelperScripts, greetingHtmlFences, isStaticGreetingBlock, normalizeRegexModifiers } = window.RPHubCardUtils;
    const templates = window.RPHubTavernTemplates;
    const bridge = window.RPHubTavernCompat;
    const { getStoredValue, setStoredValue, deleteStoredValue, initDB, getLegacyDb,
        getStorageLogicalKey, readStorageKeys } = window.RPHubStorage;
    const manifest = window.RPHubHelperPackage;
    const packageKey = 'tavern_package';
    const preferenceKey = 'rphub_tavern_permissions';
    const riskVersion = 1;
    const riskNotice = '风险提示：脚本和面板可读取当前会话、修改变量并填写草稿。沙箱不能保证断网，聊天内容等数据可能被发送到外部。请仅授权可信来源。';
    const compatNotice = '兼容层还允许读取当前身份描述、角色资料和预设，修改会话世界书副本，并向聊天请求注入提示词。';
    const enhancedNotice = `增强模式允许执行模板和 STscript，并开启兼容层。${compatNotice}`;
    const confirmAccess = (...lines) => window.confirm([riskNotice, ...lines.filter(Boolean)].join('\n\n'));
    const panelKey = uuid => `tavern_panels_${uuid}`;
    const digest = async text => {
        const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
    };
    const plain = value => value && typeof value === 'object' && !Array.isArray(value);
    const readPreferences = () => {
        try {
            const saved = JSON.parse(localStorage.getItem(preferenceKey));
            if (manifest && saved?.digest === manifest.digest && plain(saved.grants)) return saved;
        } catch (_) { /* Unavailable storage never grants permission. */ }
        return { enabled: false, grants: {} };
    };

    async function clearPanelCaches() {
        // A package upgrade invalidates the old grants, including their list of cache keys.
        const databases = [await initDB(), getLegacyDb()];
        const keys = (await Promise.all(databases.map(readStorageKeys))).flat().map(getStorageLogicalKey);
        await Promise.all([...new Set(keys.filter(key => key.startsWith(panelKey(''))))].map(deleteStoredValue));
    }

    async function loadPackage() {
        const script = document.createElement('script');
        script.src = `assets/tavern-helper/runtime.js?v=${manifest.digest}`;
        try {
            const source = await new Promise((resolve, reject) => {
                script.onload = () => resolve(script.packageSource);
                script.onerror = reject;
                document.head.append(script);
            });
            if (!source || await digest(source) !== manifest.digest) throw Error('Package mismatch');
            if (!await setStoredValue(packageKey, source)) throw Error('Storage paused');
            return source;
        } finally {
            script.remove();
        }
    }

    function panelUrl(html) {
        const raw = html.match(/\$\(\s*['"]body['"]\s*\)\.load\(\s*['"]([^'"]+)['"]\s*\)/)?.[1];
        if (!raw) return '';
        try {
            const url = new URL(raw);
            if (!['https://cdn.jsdelivr.net', 'https://testingcf.jsdelivr.net'].includes(url.origin)
                || url.username || url.password || url.search || url.hash
                || !/^\/gh\/[\w.-]+\/[\w.@-]+\/dist\/.+\/index\.html$/.test(url.pathname)) return '';
            return url.href;
        } catch (_) { return ''; }
    }

    // Only URLs already present in an authorized card can become offline imports.
    function scriptUrls(source) {
        const urls = [];
        for (const [, raw] of source.matchAll(/(?:\b(?:import|from)\s*(?:\(\s*)?|<script\b[^>]*?\bsrc\s*=\s*)['"](https:\/\/[^'"\s]+)['"]/gi)) {
            if (/\/(?:util\/mvu_zod\.js|npm\/pinia\/\+esm)$/.test(raw)) continue;
            if (!/^https:\/\/(?:cdn|testingcf)\.jsdelivr\.net\/(?:gh|npm)\/[\w@./+-]+\.(?:m?js)$/.test(raw)) continue;
            if (raw.includes('..') || raw.length > 512) continue;
            urls.push(raw);
        }
        return [...new Set(urls)];
    }

    function describe(card) {
        if (!hasHelperScripts(card)) return null;
        const helper = card.extensions?.tavern_helper;
        const scripts = [], panels = [], skipped = [], extensions = [];
        let mvu = false, scriptIndex = 0;
        function visit(items) {
            for (const item of items) {
                if (!item || item.enabled === false) continue;
                if (Array.isArray(item.scripts)) visit(item.scripts);
                if (typeof item.content !== 'string' || !item.content.trim()) continue;
                const index = ++scriptIndex;
                if (/^\s*import\s*['"]https:\/\/(?:cdn|testingcf)\.jsdelivr\.net\/gh\/MagicalAstrogy\/MagVarUpdate(?:@[\w.-]+)?\/artifact\/bundle\.js['"];?\s*$/.test(item.content)) {
                    if (!mvu) extensions.push({ key: 'mvu', name: 'MVU', source: '本地变量引擎' });
                    mvu = true;
                } else if (scriptUrls(item.content).length) {
                    const key = `script:${index}`, label = `脚本 ${index}`;
                    scripts.push({ index, key, source: item.content, imports: scriptUrls(item.content) });
                    extensions.push({ key, label, name: item.name || label, source: `卡内脚本 ${index} · 增强` });
                } else if (/\b(?:import|from)\s*['"]/.test(item.content) && !item.content.includes('/util/mvu_zod.js')) {
                    skipped.push(`脚本 ${index}：未提供对应的本地模块`);
                } else {
                    const key = `script:${index}`;
                    const label = `脚本 ${index}`;
                    scripts.push({ index, key, source: item.content });
                    extensions.push({ key, label, name: item.name || label, source: `卡内脚本 ${index}` });
                }
            }
        }
        visit(Array.isArray(helper) ? helper : Array.isArray(helper?.scripts) ? helper.scripts : []);
        for (const [index, rule] of (card.regexScripts || []).entries()) {
            if (rule.enabled === false || rule.disabled || rule.promptOnly || !rule.placement?.includes(2)) continue;
            if (rule.minDepth > 0 || rule.maxDepth < 0) continue;
            const source = rule.replacement ?? rule.replaceString ?? '';
            if (typeof source !== 'string') continue;
            if (!/<script\b/i.test(source)) continue;
            const url = panelUrl(source);
            const label = `正则 ${index + 1}`;
            if (!url && (/\.load\s*\(/.test(source) || /\$(?:`|'|<)/.test(source))) {
                skipped.push(`${label}：不支持的面板来源或替换语法`);
                continue;
            }
            const key = `panel:${index}`;
            const name = rule.name || rule.scriptName;
            extensions.push({ key, label, name: name && name !== 'Regex Script' ? name : label, url,
                source: url ? `外部面板 · ${new URL(url).host}` : `卡内面板 · ${label}` });
            panels.push({ key, pattern: rule.regex || rule.findRegex, flags: rule.flags || '',
                html: url ? '' : source, url, label });
        }
        const openings = playableGreetings(card);
        if (openings.some(text => panelMarkups(text).length)) {
            extensions.push({ key: 'opening', label: '开场', name: '开场面板', source: '卡内开场白' });
        }
        const urls = [...new Set(panels.map(p => p.url).filter(Boolean))];
        const dependencies = [...new Set([...scripts.flatMap(s => s.imports || []),
            ...panels.flatMap(p => scriptUrls(p.html)), ...openings.flatMap(scriptUrls)])];
        dependencies.forEach((url, i) => extensions.push({ key: `module:${i}`, url, module: true,
            name: url.split('/').at(-1), source: `脚本依赖 ${i + 1} · ${new URL(url).host}` }));
        const signature = JSON.stringify([card.uuid, scripts, mvu, panels, openings]);
        // Cards built from one template may share every script and opening.
        const bookSignature = JSON.stringify([card.name, card.description, card.personality,
            scripts, mvu, panels, openings, bridge.originalBook(card.worldInfo || [])]);
        const executable = (card.worldInfo || []).filter(e => e.scope !== 'global' && e.content?.includes('<%'))
            .map(entry => entry.content);
        const advanced = executable.length || skipped.length || dependencies.length || /triggerSlash|SillyTavern|getTavernVersion|#chat\b/.test(signature);
        const recommendation = advanced ? '建议增强兼容' : '建议轻量兼容';
        return { scripts, mvu, panels, urls, openings, skipped, signature, extensions, recommendation,
            dependencies, bookSignature, templateSignature: JSON.stringify(executable) };
    }

    // Only touch transfer copies. A local snapshot may predate edits to the card's profile;
    // a portable match must be bound to the new UUID before that card is edited again.
    window.rebindTavernBooks = async (card, histories, target = card) => {
        const snapshots = [];
        for (const history of histories) {
            for (const message of history) {
                const snapshot = message?.tavernBook;
                if (snapshot?.fingerprint || snapshot?.bookHash) snapshots.push(snapshot);
            }
        }
        if (!snapshots.length || !window.crypto?.subtle) return;
        const profile = describe(card);
        if (!profile) return;
        const [local, portable] = await Promise.all([digest(profile.signature), digest(profile.bookSignature)]);
        const copy = target === card ? null : describe(target);
        const [fingerprint, bookHash] = copy
            ? await Promise.all([digest(copy.signature), digest(copy.bookSignature)]) : [local, portable];
        for (const snapshot of snapshots) {
            if (snapshot.fingerprint !== local && snapshot.bookHash !== portable) continue;
            snapshot.fingerprint = fingerprint;
            snapshot.bookHash = bookHash;
        }
    };

    function matchPanel(rule, text) {
        const literal = rule.pattern.match(/^\/(.*)\/([gimsuy]*)$/s);
        const { pattern, flags } = normalizeRegexModifiers(literal ? literal[1] : rule.pattern,
            literal ? literal[2] : rule.flags);
        return pattern && new RegExp(pattern, flags).exec(text);
    }

    function panelMarkups(text) {
        if (!/```|~~~/.test(text) || /^\s*(?:<!doctype|<html\b)/i.test(text) && /<\/html>\s*$/i.test(text)) {
            return /<(?:html|body|script|head)\b/i.test(text) && !isStaticGreetingBlock(text) ? [text] : [];
        }
        const panels = new Set();
        for (const [, , html, close] of text.matchAll(greetingHtmlFences())) {
            if (!close || isStaticGreetingBlock(html)) continue;
            panels.add(html);
            if (panels.size === 3) break;
        }
        return [...panels];
    }

    async function downloadPanel(url, module = false) {
        const response = await fetch(url, {
            credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
            signal: AbortSignal.timeout(15000)
        });
        if (!response.ok || Number(response.headers.get('content-length')) > 1500000) throw Error('Panel unavailable');
        const html = await response.text();
        if (!html.trim() || html.length > 1500000 || (module ? /^\s*</.test(html)
            : !/<(?:html|body|script)\b/i.test(html))) throw Error('Invalid resource');
        return html;
    }

    function frameFor(source, parent, boot, receive) {
        const frame = document.createElement('iframe');
        const isPanel = !!boot.panel;
        const enhanced = !!boot.enhanced;
        frame.title = boot.panel ? `酒馆助手交互面板 · ${boot.panel.label}` : '酒馆助手运行时';
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.referrerPolicy = 'no-referrer';
        frame.hidden = !boot.panel;
        frame.className = 'tavern-frame';
        const { port1, port2 } = new MessageChannel();
        let loaded = false;
        frame.onload = () => {
            if (loaded) return receive({ type: 'failure' });
            loaded = true;
            frame.contentWindow.postMessage(boot, '*', [port2]);
            boot = null;
        };
        const policy = "default-src 'none'; " + (enhanced
            ? (isPanel ? "script-src 'unsafe-inline' blob:; " : "worker-src blob:; script-src 'unsafe-inline' 'unsafe-eval' blob:; ")
            : "script-src 'unsafe-inline'; ")
            + "style-src 'unsafe-inline'; "
            + "img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";
        frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">`
            + '<meta name="referrer" content="no-referrer"><style>body{margin:0;overflow-wrap:anywhere}</style>'
            + `<body><script${enhanced ? ' type="module"' : ''}>${source.replace(/<\/script/gi, '<\\/script')}<\/script></body>`;
        let timer, waitingFor;
        function expectReady(revision) {
            clearTimeout(timer);
            waitingFor = revision;
            timer = setTimeout(() => receive({ type: 'failure', stage: 'timeout' }), 15000);
        }
        expectReady(boot.revision);
        port1.onmessage = ({ data }) => {
            if (data?.type === 'ready') {
                if (!frame.dataset.ready && !!data.enhanced !== enhanced) return receive({ type: 'failure' });
                if (data.revision === waitingFor) clearTimeout(timer);
                frame.dataset.ready = 'true';
            }
            if (data?.type === 'height' && isPanel && Number.isFinite(data.height)) {
                frame.style.height = `${Math.min(1600, Math.max(80, data.height))}px`;
            } else receive(data);
        };
        parent.append(frame);
        return {
            post(message) {
                // A card listener may stall after startup. Only the latest update can clear the deadline.
                if (message.type === 'update') expectReady(message.revision);
                port1.postMessage(message);
            },
            hide() { frame.hidden = true; },
            close() {
                clearTimeout(timer);
                frame.onload = null;
                port1.close();
                frame.remove();
            }
        };
    }

    async function probe(pkg) {
        const sample = `if (getChatMessages('0')[0]?.message === 'Test'
            && await triggerSlash('/setvar key=x 3 | /incvar x | /getvar x') === '4'
            && Number(getVariables().x) === 4
            && formatAsTavernRegexedString('alpha','ai_output','display') === 'beta') {
                eventOn(tavern_events.MESSAGE_RECEIVED, id => {
                    if (id === 1 && getChatMessages('1')[0].message === 'Reply') {
                        createChatMessages([{role:'user',message:'core-ok'}]);
                    }
                });
            }`;
        const panel = { label: '自检', html: `<body><output></output><script>
            if (retrieveDisplayedMessage(0).text() === 'Test') {
                createChatMessages([{role:'user',message:'panel-ok'}]);
            }</script></body>` };
        for (const view of [null, panel]) await new Promise((resolve, reject) => {
            const example = {
                type: 'boot', enhanced: true, revision: 1, stateToken: '', version: pkg.helper, entry: pkg.entry, panel: view,
                name: 'RP-Hub', user: 'Test', openings: ['Test'], opening: 0, canSwipe: false,
                scripts: view ? [] : [{ source: sample, index: 0 }], mvu: false, state: {}, book: [], bookVersion: 1,
                messages: [{ role: 'assistant', text: 'Test' }],
                compat: { character: {}, prompts: [], description: '', settings: {},
                    regex: [{ placement: [2], findRegex: 'alpha', replaceString: 'beta', markdownOnly: true }] }
            };
            let passed = false, updated = false;
            const frame = frameFor(pkg.code, document.body, example, message => {
                if (message?.type === 'draft' && message.text === (view ? 'panel-ok' : 'core-ok')) passed = true;
                if (!['ready', 'failure', 'warning'].includes(message?.type)) return;
                const ok = message.type === 'ready' && !message.degraded;
                if (!view && ok && !updated && message.revision === 1) {
                    updated = true;
                    return frame.post({ type: 'update', revision: 2, from: 1, stateToken: '', state: {},
                        messages: [{ role: 'assistant', text: 'Reply' }] });
                }
                frame.close();
                if (ok && passed && message.revision === (view ? 1 : 2)) resolve();
                else reject(Error(`增强包自检失败（${view ? '交互面板' : '助手核心'}）`));
            });
            frame.hide();
        });
    }

    window.useTavernHelper = ({ card, characters, history, user, input, scope, switching, generating, presets, settings, isPresetEnabled,
        canSwipe, selectOpening, save, saveBook, toast, mainText }) => {
        const mount = ref(null);
        const preferences = ref(readPreferences());
        const profile = computed(() => describe(card.value));
        const fingerprint = ref(''), bookHash = ref('');
        const installed = computed(() => !!manifest && preferences.value.digest === manifest.digest);
        const enabled = computed(() => installed.value && preferences.value.enabled === true);
        // Keep matching preferences and cache references, but never run on consent to an older notice.
        const savedGrant = computed(() => {
            const entry = preferences.value.grants[card.value?.uuid];
            return fingerprint.value && entry?.fingerprint === fingerprint.value ? entry : null;
        });
        const grant = computed(() => savedGrant.value?.riskVersion === riskVersion ? savedGrant.value : null);
        const runtime = window.useTavernPackage({ probe, toast, operation, locked: () => generating.value || switching() });
        const pack = runtime.ui;
        const preferred = ref(''), templateHash = ref('');
        const mode = computed(() => grant.value?.mode || preferred.value || savedGrant.value?.mode || 'light');
        const enhanced = computed(() => mode.value === 'enhanced' && pack.enabled && !!pack.id && grant.value?.runtime === pack.id
            && !!templateHash.value && grant.value?.templates === templateHash.value);
        const authorized = computed(() => !!grant.value);
        const runnable = computed(() => enabled.value && authorized.value && (mode.value === 'light' || enhanced.value));
        const compat = computed(() => runnable.value && (enhanced.value || grant.value?.compat === true));
        const surface = computed(() => compat.value
            ? bridge.surface(card.value, user, presets.value, settings, isPresetEnabled) : null);
        const hasPanels = computed(() => !!profile.value?.urls.length);
        const remote = computed(() => !!grant.value?.panels && profile.value.urls.some(url => !!cached.value[url]));
        const busy = ref(false), active = ref(false), trouble = ref(''), pending = ref(false);
        const issues = ref([]), missing = ref([]), covered = ref([]), mounted = ref([]);
        const cached = shallowRef({});
        const beforeGrant = ref(null);
        const disabledKeys = computed(() => grant.value?.disabled || beforeGrant.value || savedGrant.value?.disabled || []);
        const isOn = key => !disabledKeys.value.includes(key);
        const modules = computed(() => enhanced.value ? Object.fromEntries(profile.value.dependencies
            .filter((url, index) => isOn(`module:${index}`) && cached.value[url]).map(url => [url, cached.value[url]])) : {});
        const readyScript = script => !script.imports || script.imports.every(url => modules.value[url]);
        const useMvu = computed(() => profile.value?.mvu && isOn('mvu'));
        const extensions = computed(() => (profile.value?.extensions || []).map(item => {
            const on = isOn(item.key);
            const downloaded = !!cached.value[item.url];
            const script = profile.value.scripts.find(s => s.key === item.key);
            const failed = item.label && issues.value.some(issue => item.key === 'opening'
                ? /^开场(?: \d+)?：/.test(issue) : issue.startsWith(`${item.label}：`));
            const status = !authorized.value ? '未授权' : !on ? '已停用' : !enabled.value ? '全局已关闭' : !runnable.value ? '未运行'
                : pending.value ? '加载中' : failed ? '异常' : !active.value ? '未运行'
                : item.module && !enhanced.value ? '需增强兼容' : script && !readyScript(script) ? '缺少依赖'
                : item.url && !downloaded ? '未下载'
                : item.key === 'opening' || item.key.startsWith('panel:')
                    ? mounted.value.includes(item.label) ? '已加载' : '待匹配'
                    : '已启用';
            return { ...item, on, downloaded, status };
        }));
        const authorizedCards = computed(() => {
            const names = new Map(characters.value.map(c => [c.uuid, c.name]));
            return Object.entries(preferences.value.grants).map(([uuid, entry]) => ({
                uuid, name: names.get(uuid) || '已移除的角色卡', remote: !!entry.panels,
                current: uuid === card.value?.uuid, compat: entry.compat === true, mode: entry.mode || 'light'
            }));
        });
        const diagnose = issue => {
            if (issues.value.length < 24 && !issues.value.includes(issue)) issues.value.push(issue);
        };
        const diagnostics = computed(() => !enabled.value || !authorized.value ? []
            : [...(snapshot.value && !matchingSnapshot.value ? ['会话世界书与当前卡不匹配，已使用原卡内容'] : []),
            ...profile.value.skipped, ...profile.value.scripts.filter(s => isOn(s.key) && !readyScript(s))
                .map(s => `脚本 ${s.index}：${enhanced.value ? '缺少已授权的脚本依赖' : '需要增强兼容环境'}`),
            ...issues.value, ...missing.value.map(url =>
                `外部面板 ${profile.value.urls.indexOf(url) + 1}：未下载成功`)]);
        let code = '', entry, epoch = 0, revision = 0, core, panelFrames = [], selected = [];
        let expectedHistory, sentBook, sentLibrary, bookVersion = 0, stateToken = '', request = null;
        const collecting = ref(false), readers = new Map();
        let deferredPanels = [], outcome;
        const rendered = new Map();
        watch(generating, value => { collecting.value = value && compat.value; }, { flush: 'sync' });
        const paused = computed(() => generating.value && !collecting.value);
        const transcript = computed(() => !runnable.value || paused.value ? null
            : history.value.map(msg => ({ msg, content: msg.content, id: msg.id })));
        const original = computed(() => bridge.originalBook(card.value?.worldInfo || []));
        const snapshot = computed(() => compat.value
            ? history.value.findLast(m => m.tavernBook !== undefined)?.tavernBook : null);
        const matchingSnapshot = computed(() => snapshot.value && fingerprint.value
            && (snapshot.value.fingerprint === fingerprint.value || snapshot.value.bookHash === bookHash.value));
        const book = computed(() => {
            if (matchingSnapshot.value) {
                try { return bridge.parseBook(snapshot.value.json); }
                catch { diagnose('会话世界书无效，已使用原卡内容'); }
            }
            return original.value;
        });
        const modifiedBook = computed(() => book.value !== original.value);
        const library = computed(() => {
            if (!enhanced.value) return null;
            if (matchingSnapshot.value) {
                try { return bridge.parseLibrary(snapshot.value.library); }
                catch { diagnose('会话附加世界书格式无效'); }
            }
            return bridge.parseLibrary();
        });
        function bookData() {
            if (sentBook !== book.value || sentLibrary !== library.value) {
                sentBook = book.value;
                sentLibrary = library.value;
                bookVersion++;
            }
            return { book: sentBook, library: sentLibrary, bookVersion };
        }
        async function writeBook({ id, json, base, collection }, sender) {
            if (typeof id !== 'string' || id.length > 64) return;
            const generation = epoch, story = scope();
            let ok = false;
            try {
                if (base !== bookData().bookVersion || !history.value.length) throw Error('Stale book');
                const entries = bridge.parseBook(json);
                const value = JSON.stringify(entries);
                const extra = enhanced.value ? JSON.stringify(bridge.parseLibrary(collection))
                    : matchingSnapshot.value ? snapshot.value.library : undefined;
                if (value.length + (extra?.length || 0) > 4000000) throw Error('Book too large');
                ok = await saveBook({ fingerprint: fingerprint.value, bookHash: bookHash.value, json: value, library: extra });
            } catch { ok = false; }
            if (generation !== epoch || story !== scope() || !compat.value) {
                return sender.post({ type: 'book', id, ok });
            }
            if (!ok) diagnose('会话世界书未保存，请检查存储空间或重新读取后重试');
            // The book watcher publishes committed changes to all peers. Only the writer needs a receipt.
            sender.post({ type: 'book', ...bookData(), id, ok });
        }
        watch(surface, (value, previous) => {
            if (!value || !previous || switching()) return;
            for (const peer of [core, ...panelFrames]) peer?.post({ type: 'surface', compat: value });
        }, { flush: 'post' });
        watch([book, library], ([next, extra]) => {
            if (!compat.value || !core || switching() || (sentBook === next && sentLibrary === extra)) return;
            const update = { type: 'book', ...bookData() };
            for (const peer of [core, ...panelFrames]) peer.post(update);
        }, { flush: 'post' });
        const awaitingSend = ref(false);
        function cancelRequest() {
            if (request?.sent) request.frame.close();
            else request?.frame.post({ type: 'result', cancelled: true });
            request = null;
            awaitingSend.value = false;
        }
        const stopPanels = (defer = false) => {
            if (!defer) {
                for (const frame of deferredPanels) if (frame !== request?.frame) frame.close();
                deferredPanels = [];
            }
            panelFrames.forEach(f => {
                if (defer) {
                    f.hide();
                    deferredPanels.push(f);
                } else if (f === request?.frame && request.sent) f.hide();
                else f.close();
            });
            panelFrames = [];
            selected = [];
            covered.value = [];
            mounted.value = [];
        };
        function stop() {
            epoch++;
            rendered.clear();
            outcome = undefined;
            for (const reader of readers.values()) reader.finish([]);
            cancelRequest();
            core?.close();
            core = null;
            stopPanels();
            active.value = pending.value = false;
            cached.value = {};
            expectedHistory = sentBook = sentLibrary = null;
            issues.value = [];
            missing.value = [];
            stateToken = '';
            code = '';
            entry = undefined;
        }
        onBeforeUnmount(stop);
        const onPermissions = event => {
            if (event.key !== preferenceKey && event.key !== null) return;
            preferences.value = readPreferences();
            if (!installed.value) code = '';
        };
        window.addEventListener('storage', onPermissions);
        onBeforeUnmount(() => window.removeEventListener('storage', onPermissions));
        function preferencesSet(next) {
            localStorage.setItem(preferenceKey, JSON.stringify(next));
            preferences.value = next;
        }
        async function operation(fn) {
            if (busy.value) return;
            busy.value = true;
            try { await fn(); }
            catch (_) { toast('酒馆助手操作失败，请检查本地存储或资源是否可用', 'error'); }
            finally { busy.value = false; }
        }
        const install = () => operation(async () => {
            if (!manifest || !window.crypto?.subtle) return toast('请在本地文件或 HTTPS 环境中安装酒馆助手', 'warning');
            await clearPanelCaches();
            code = await loadPackage();
            preferencesSet({ digest: manifest.digest, enabled: false, grants: {} });
            toast('酒馆助手已安装', 'success');
        });
        const uninstall = () => operation(async () => {
            preferencesSet({ enabled: false, grants: {} });
            code = '';
            await Promise.all([deleteStoredValue(packageKey), clearPanelCaches()]);
        });
        const toggle = () => operation(() => preferencesSet({ ...preferences.value, enabled: !enabled.value }));
        async function revoke(uuid) {
            if (!uuid || !Object.hasOwn(preferences.value.grants, uuid)) return;
            const grants = { ...preferences.value.grants };
            delete grants[uuid];
            preferencesSet({ ...preferences.value, grants });
            await deleteStoredValue(panelKey(uuid));
        }
        const authorize = () => operation(async () => {
            const uuid = card.value?.uuid;
            if (!uuid) return;
            if (authorized.value) return revoke(uuid);
            const choice = mode.value;
            if (choice === 'native' || (choice === 'enhanced' && !pack.enabled)) return;
            const runtimeId = choice === 'enhanced' ? pack.id : null;
            const previous = savedGrant.value;
            if (!enabled.value || !fingerprint.value || !confirmAccess(
                runtimeId ? enhancedNotice : previous?.compat ? compatNotice : '',
                previous?.panels && '本次授权包括此前缓存的第三方脚本和面板。',
                `允许运行「${card.value.name}」的脚本和面板？`
            )) return;
            const approved = fingerprint.value;
            if (!previous && preferences.value.grants[uuid]) await revoke(uuid);
            if (approved !== fingerprint.value || !enabled.value || card.value?.uuid !== uuid
                || (runtimeId && (!pack.enabled || runtimeId !== pack.id))) return;
            preferencesSet({ ...preferences.value, grants: {
                ...preferences.value.grants, [uuid]: { ...previous, riskVersion, fingerprint: approved, disabled: [...disabledKeys.value],
                    mode: choice, runtime: runtimeId, templates: templateHash.value }
            } });
        });
        const updateGrant = next => preferencesSet({ ...preferences.value, grants: {
            ...preferences.value.grants, [card.value.uuid]: next
        } });
        const chooseMode = choice => operation(() => {
            if (!['native', 'light', 'enhanced'].includes(choice) || !enabled.value || !fingerprint.value
                || generating.value || switching() || (choice === 'enhanced' && !pack.enabled)) return;
            if (!authorized.value) {
                preferred.value = choice;
                return;
            }
            if (choice === 'enhanced' && !confirmAccess(enhancedNotice, `为「${card.value.name}」开启增强模式？`)) return;
            updateGrant({ ...grant.value, mode: choice, runtime: choice === 'enhanced' ? pack.id : null,
                templates: templateHash.value });
        });
        const toggleCompat = () => operation(() => {
            if (!grant.value || !enabled.value || mode.value !== 'light' || generating.value || switching()) return;
            if (!compat.value && !confirmAccess(compatNotice, `为「${card.value.name}」开启 SillyTavern 兼容层？`)) return;
            updateGrant({ ...grant.value, compat: !compat.value });
        });
        const resetBook = () => operation(async () => {
            if (!compat.value || !modifiedBook.value || !history.value.length || switching() || generating.value
                || !window.confirm('恢复当前会话分支的原卡世界书？之前楼层的快照和其他会话不会改变。')) return;
            if (!await saveBook(null)) toast('恢复原卡世界书失败，已保留会话副本', 'error');
        });
        const toggleExtension = key => operation(() => {
            if (!enabled.value || !fingerprint.value || !profile.value.extensions.some(item => item.key === key)) return;
            const disabled = new Set(disabledKeys.value);
            if (disabled.has(key)) disabled.delete(key);
            else disabled.add(key);
            if (grant.value) updateGrant({ ...grant.value, disabled: [...disabled] });
            else beforeGrant.value = [...disabled];
        });
        const changePanels = (urls, remove = false) => operation(async () => {
            const entry = grant.value, uuid = card.value?.uuid;
            const dependency = urls.length === 1 && profile.value?.dependencies.includes(urls[0]);
            if (!entry || !runnable.value || pending.value || !urls.length
                || !(dependency ? enhanced.value : urls.every(url => profile.value.urls.includes(url)))) return;
            const panels = { ...cached.value };
            const failed = new Set(missing.value);
            if (remove) {
                for (const url of urls) {
                    delete panels[url];
                    failed.delete(url);
                }
            } else {
                if (new Set([...Object.keys(panels), ...urls]).size > 8) return toast('单卡外部面板数量超过限制', 'warning');
                if (!confirmAccess(enhanced.value ? enhancedNotice : compat.value ? compatNotice : '',
                    `下载并授权以下第三方${dependency ? '脚本' : '面板'}？资源将缓存在本机。`, urls.join('\n'))) return;
                const results = await Promise.allSettled(urls.map(url => downloadPanel(url, dependency)));
                if (entry !== grant.value || !runnable.value) return;
                results.forEach((result, i) => {
                    const url = urls[i];
                    if (result.status === 'fulfilled') {
                        panels[url] = result.value;
                        failed.delete(url);
                    } else if (dependency) toast('脚本下载失败，未更改本地缓存', 'warning');
                    else if (!panels[url]) failed.add(url);
                    else toast('面板更新失败，已保留原有缓存', 'warning');
                });
                if (!results.some(result => result.status === 'fulfilled')) {
                    missing.value = [...failed];
                    if (failed.size) toast('面板下载失败，请检查网络后重试', 'warning');
                    return;
                }
            }
            const next = { ...entry, failed: [...failed] };
            if (Object.keys(panels).length) {
                const bundle = JSON.stringify(panels);
                next.panels = await digest(bundle);
                if (entry !== grant.value || !runnable.value) return;
                if (!await setStoredValue(panelKey(uuid), bundle)) throw Error('Storage paused');
            } else {
                delete next.panels;
                await deleteStoredValue(panelKey(uuid));
            }
            if (entry === grant.value && enabled.value) updateGrant(next);
        });
        const toggleRemote = (retry = false) => changePanels(retry ? missing.value : profile.value?.urls || [], remote.value && !retry);

        watch([
            () => profile.value?.signature, () => profile.value?.templateSignature, () => profile.value?.bookSignature
        ], async ([signature, templates, portableSignature], _, onCleanup) => {
            fingerprint.value = '';
            bookHash.value = '';
            templateHash.value = '';
            preferred.value = '';
            beforeGrant.value = null;
            if (!signature || !window.crypto?.subtle) return;
            let cancelled = false;
            onCleanup(() => { cancelled = true; });
            const [value, approved, portable] = await Promise.all([digest(signature), digest(templates), digest(portableSignature)]);
            if (!cancelled) {
                templateHash.value = approved;
                bookHash.value = portable;
                fingerprint.value = value;
            }
        }, { immediate: true, flush: 'sync' });

        const latestState = () => history.value.findLast(m => m.tavernState)?.tavernState || {};
        // A newly mounted panel needs complete history, but the text of unchanged
        // messages was already parsed for the core. Never cache mutable variables.
        const textCache = new WeakMap();
        const messagesFrom = from => history.value.slice(from).map(m => {
            let item = textCache.get(m);
            if (!item || item.content !== m.content || item.role !== m.role) {
                item = { role: m.role, content: m.content, text: mainText(m) };
                textCache.set(m, item);
            }
            return { id: m.id, role: m.role, name: m.name, text: item.text, floor: Vue.toRaw(m.tavernVariables) };
        });
        function payload(forPanel = false) {
            const { scripts, openings } = profile.value;
            const first = history.value[0];
            const opening = first.role !== 'assistant' ? -1 :
                openings[first.greetingIndex] === first.content ? first.greetingIndex : openings.indexOf(first.content);
            return {
                type: 'boot', revision, stateToken, enhanced: enhanced.value, entry,
                version: enhanced.value ? pack.current.helper : manifest.version, user: user.name, name: card.value.name,
                scripts: forPanel ? [] : scripts.filter(item => isOn(item.key) && readyScript(item)), mvu: useMvu.value,
                modules: modules.value,
                openings, opening, canSwipe: canSwipe(),
                variables: Vue.toRaw(card.value.extensions?.tavern_helper?.variables),
                state: Vue.toRaw(latestState()), ...bookData(), compat: surface.value, messages: messagesFrom(0)
            };
        }

        function restoreVariables(sender) {
            sender.post({ type: 'sync', revision, stateToken, state: Vue.toRaw(latestState()),
                floors: history.value.map((m, i) => [i, Vue.toRaw(m.tavernVariables) || {}]) });
        }

        function persist({ json, base, token }, sender) {
            // Two panels may have read the same floor before either write arrived.
            if (base !== stateToken || typeof token !== 'string' || !token || token === base || token.length > 64) {
                restoreVariables(sender);
                diagnose('面板同时写入，已保留先到的修改，请重试后一次操作');
                return;
            }
            if (typeof json !== 'string' || json.length > 4000000) throw Error('Invalid snapshot');
            const { state, floors } = JSON.parse(json, (key, value) =>
                ['__proto__', 'prototype', 'constructor'].includes(key) ? undefined : value);
            if (!plain(state) || !Array.isArray(floors) || floors.length > history.value.length) throw Error('Invalid data');
            const seen = new Set();
            for (const pair of floors) {
                if (!Array.isArray(pair) || pair.length !== 2) throw Error('Invalid floor');
                const [index, floor] = pair;
                if (!Number.isInteger(index) || index < 0 || index >= history.value.length
                    || seen.has(index) || !plain(floor)) throw Error('Invalid floor');
                seen.add(index);
            }
            stateToken = token;
            // Keep the state on the floor that produced it. Truncating chat must
            // not carry a later panel's edits into an earlier story branch.
            history.value.at(-1).tavernState = state;
            for (const [index, floor] of floors) history.value[index].tavernVariables = floor;
            save();
            const sync = { type: 'sync', revision, stateToken, state, floors };
            for (const peer of [core, ...panelFrames]) if (peer && peer !== sender) peer.post(sync);
        }

        let panelDraft = null;
        watch(input, text => { if (text !== panelDraft?.text) panelDraft = null; }, { flush: 'sync' });
        watch([scope, () => history.value[0]], () => {
            if (panelDraft && input.value === panelDraft.text) input.value = '';
        });
        function offerDraft(text, sender) {
            if (generating.value || typeof text !== 'string' || !text.trim() || text.length > 16000) return false;
            if (input.value === text) return true;
            if (input.value && (request || panelDraft?.sender !== sender)) {
                toast('已保留原有草稿，未覆盖输入框', 'info');
                return false;
            }
            panelDraft = { text, sender };
            input.value = text;
            toast('已填入草稿，请确认后发送', 'info');
            return true;
        }

        // Only the normal Send action can approve a panel's request. A retained
        // frame gets one reply, without access to the request or model settings.
        function confirmDraft(text) {
            if (!request || request.sent) return;
            if (text !== request.text.trim()) return cancelRequest();
            request.sent = true;
            request.userIndex = history.value.length;
            awaitingSend.value = false;
        }

        function finishRequest() {
            if (!request?.sent || generating.value) return;
            const sent = history.value[request.userIndex], reply = history.value.at(-1);
            if (sent?.role !== 'user' || sent.content !== request.text.trim()
                || reply?.role !== 'assistant' || reply.responseError) return cancelRequest();
            const { frame } = request;
            request = null;
            frame.post({ type: 'result', text: mainText(reply) });
            setTimeout(() => frame.close(), 1000);
        }

        function openFrame(panel = null, boot = payload()) {
            const generation = epoch, story = scope();
            const instance = frameFor(code, mount.value, { ...boot, panel }, message => {
                const current = generation === epoch && story === scope() && !switching() && runnable.value;
                if (message?.type === 'writeBook') {
                    if (!current || !compat.value || (panel && !panelFrames.includes(instance))
                        || message.revision !== revision || expectedHistory !== transcript.value) {
                        // A stale writer still needs a receipt to release its edit lock.
                        instance.post({ type: 'book', id: message.id, ok: false });
                    } else {
                        writeBook(message, instance);
                    }
                    return;
                }
                if (!current) return;
                if (message?.type === 'prepared') {
                    const reader = readers.get(instance);
                    if (!compat.value || !reader || reader.id !== message.id) return;
                    try {
                        const prompts = bridge.parsePrompts(message.json);
                        if (reader.jobs.size && Array.isArray(message.rendered)) {
                            let total = 0;
                            for (const pair of message.rendered.slice(0, reader.jobs.size)) {
                                if (!Array.isArray(pair) || !reader.jobs.has(pair[0]) || typeof pair[1] !== 'string'
                                    || pair[1].length > 128000 || (total += pair[1].length) > 512000) continue;
                                rendered.set(pair[0], { source: reader.jobs.get(pair[0]), content: pair[1] });
                            }
                        }
                        reader.finish(prompts);
                    }
                    catch {
                        diagnose('注入提示词格式无效，已跳过');
                        reader.finish([]);
                    }
                    return;
                }
                if (panel && !panelFrames.includes(instance)) return;
                if (message.type === 'failure') {
                    if (!panel) {
                        const reason = message.stage === 'timeout' ? (active.value ? '消息同步超时' : '启动超时') : '运行失败';
                        stop();
                        trouble.value = `${reason}，已回退到文本模式`;
                        if (enhanced.value && pack.previous) void runtime.recover(pack.id);
                    } else {
                        if (request?.frame === instance) cancelRequest();
                        instance.close();
                        panelFrames = panelFrames.filter(f => f !== instance);
                        covered.value = covered.value.filter(label => label !== panel.label);
                        mounted.value = mounted.value.filter(label => label !== panel.label);
                        const reason = message.stage === 'binding' ? '不支持的捕获位置'
                            : message.stage === 'timeout' ? '启动超时' : '加载失败';
                        diagnose(`${panel.label}：${reason}，已保留正文`);
                    }
                    return;
                }
                if (message.revision !== revision || expectedHistory !== transcript.value) return;
                switch (message.type) {
                    case 'ready':
                        if (!panel) {
                            active.value = true;
                            pending.value = false;
                            showPanels();
                        } else {
                            mounted.value.push(panel.label);
                            if (panel.matched && !message.degraded) covered.value.push(panel.label);
                        }
                        break;
                    case 'save':
                        try { persist(message, instance); }
                        catch (_) {
                            restoreVariables(instance);
                            trouble.value = '变量保存失败';
                        }
                        break;
                    case 'swipe':
                        if (canSwipe() && Number.isInteger(message.index) && message.index >= 0
                            && message.index < profile.value.openings.length) selectOpening(message.index);
                        break;
                    case 'draft':
                        offerDraft(message.text, instance);
                        break;
                    case 'generate':
                        if (!panel || request || !offerDraft(message.text, instance)) {
                            instance.post({ type: 'result', cancelled: true });
                        } else {
                            request = { text: message.text, frame: instance };
                            awaitingSend.value = true;
                        }
                        break;
                    case 'warning': {
                        const label = panel?.label || (Number.isInteger(message.index) ? `脚本 ${message.index}` : '运行时');
                        const reason = {
                            dependency: '外部模块未加载', timeout: '脚本初始化超时',
                            mvu: 'MVU 变量校验或更新失败', event: '事件处理失败'
                        }[message.stage] || '脚本执行异常';
                        diagnose(`${label}：${reason}`);
                        if (panel) covered.value = covered.value.filter(value => value !== panel.label);
                        break;
                    }
                }
            });
            return instance;
        }

        function showPanels() {
            if (collecting.value || (deferredPanels.length && history.value.at(-1)?.role === 'user')) return;
            stopPanels();
            const last = history.value.at(-1);
            if (last?.role !== 'assistant' || generating.value) return;
            const { openings, panels } = profile.value;
            const bySource = new Map();
            if (isOn('opening') && history.value.length === 1 && openings.includes(last.content)) {
                for (const [index, html] of panelMarkups(last.content).entries()) {
                    bySource.set(html, { html, label: index ? `开场 ${index + 1}` : '开场' });
                }
            }
            let text = mainText(last);
            if (useMvu.value && history.value.length > 1 && !text.includes('<StatusPlaceHolderImpl/>')) text += '\n<StatusPlaceHolderImpl/>';
            for (const rule of panels) {
                if (!isOn(rule.key)) continue;
                try {
                    const match = matchPanel(rule, text);
                    if (!match) continue;
                    const html = rule.url ? cached.value[rule.url] : panelMarkups(rule.html)[0];
                    if (!html || bySource.has(html)) continue;
                    const captures = /\$(?:\d|&)/.test(rule.html) ? Array.from(match) : null;
                    // Captures travel as data. Only the isolated document binds them.
                    bySource.set(html, { html, label: rule.label, captures, index: match.index,
                        matched: captures || /^<option>/i.test(match[0]) ? match[0] : '' });
                } catch (_) { diagnose(`${rule.label}：匹配表达式无效`); }
            }
            selected = [...bySource.values()].sort((a, b) => (a.index || 0) - (b.index || 0)).slice(0, 3);
            if (selected.length) {
                const boot = payload(true);
                panelFrames = selected.map(panel => openFrame(panel, boot));
            }
        }

        function coveredRanges(text, message) {
            if (!active.value || !message || message !== history.value.at(-1) || !covered.value.length) return [];
            return selected.filter(panel => covered.value.includes(panel.label)
                && panel.matched && text.startsWith(panel.matched, panel.index))
                .map(panel => ({ start: panel.index, end: panel.index + panel.matched.length }));
        }

        async function start() {
            stop();
            trouble.value = '';
            if (!mount.value || switching() || !transcript.value?.length) return;
            pending.value = true;
            const generation = epoch;
            try {
                if (enhanced.value) {
                    const pkg = await runtime.load();
                    if (generation !== epoch || !enhanced.value) return;
                    code = pkg.code;
                    entry = pkg.entry;
                } else {
                    const value = await getStoredValue(packageKey);
                    if (!value || await digest(value) !== manifest.digest) throw Error('Invalid runtime');
                    if (generation !== epoch) return;
                    code = value;
                }
                missing.value = profile.value.urls.filter(url => grant.value.failed?.includes(url));
                if (grant.value.panels) {
                    const bundle = await getStoredValue(panelKey(card.value.uuid));
                    const valid = bundle && await digest(bundle) === grant.value?.panels;
                    if (generation !== epoch) return;
                    if (valid) cached.value = JSON.parse(bundle);
                    else {
                        trouble.value = '面板缓存已失效，请重新下载';
                        missing.value = profile.value.urls;
                    }
                }
                if (!transcript.value?.length) return stop();
                expectedHistory = transcript.value;
                core = openFrame();
            } catch (_) {
                if (generation !== epoch) return;
                stop();
                trouble.value = '运行包不可用，请重新安装';
                if (enhanced.value && pack.previous) void runtime.recover(pack.id);
            }
        }
        watch([mount, enabled, grant, runnable, scope, switching, () => history.value[0],
            () => history.value[0]?.content, () => user.name, () => card.value?.name], start, { flush: 'post' });
        watch(transcript, next => {
            if (switching() || expectedHistory === next) return;
            if (!core) {
                if (next?.length && !pending.value) start();
                return;
            }
            if (!next) {
                stopPanels();
                if (!request?.sent) cancelRequest();
                return;
            }
            if (!history.value.length) return stop();
            if (!request?.sent) cancelRequest();
            else if (history.value.length > request.userIndex + 1) finishRequest();
            // Keep the previous panel alive just long enough to resolve its prompt filters.
            const addedUser = next.length > expectedHistory.length && history.value.at(-1)?.role === 'user';
            stopPanels(compat.value && (collecting.value || addedUser));
            // Rebuild from the first changed message. An in-flight update has not
            // acknowledged its variables yet, so it cannot supply a stable prefix.
            let from = 0;
            if (!pending.value) {
                while (from < next.length && from < expectedHistory.length) {
                    const a = expectedHistory[from], b = next[from];
                    if (a.msg !== b.msg || a.content !== b.content || a.id !== b.id) break;
                    from++;
                }
            }
            pending.value = true;
            revision++;
            expectedHistory = next;
            const update = { type: 'update', revision, stateToken, from, messages: messagesFrom(from),
                canSwipe: canSwipe(), state: Vue.toRaw(latestState()), outcome };
            outcome = undefined;
            if (sentBook !== book.value || sentLibrary !== library.value) Object.assign(update, bookData());
            core.post(update);
        }, { flush: 'post' });
        watch(generating, value => { if (!value) finishRequest(); }, { flush: 'post' });

        function invalidate(index) {
            // Edits and deletions also invalidate snapshots while the helper is disabled.
            for (const msg of history.value.slice(index)) {
                delete msg.tavernVariables;
                delete msg.tavernState;
                delete msg.tavernBook;
            }
        }

        function settled() {
            if (!pending.value) return;
            // Do not wait indefinitely on faulty scripts when composing a user turn.
            return new Promise(resolve => {
                const finish = () => { clearTimeout(timer); dispose(); resolve(); };
                const dispose = watch(pending, value => { if (!value) finish(); });
                const timer = setTimeout(finish, 2500);
            });
        }

        function readPrompts(frame) {
            return new Promise(resolve => {
                const jobs = new Map();
                if (frame === core && enhanced.value) {
                    const allowed = new Map(original.value.map(row => [row.uid, row.content]));
                    for (const item of book.value) {
                        if (item.disable || !item.content.includes('<%') || allowed.get(item.uid) !== item.content) continue;
                        jobs.set(item.uid, item.content);
                    }
                }
                const id = crypto.randomUUID();
                const finish = rows => {
                    readers.delete(frame);
                    clearTimeout(timer);
                    resolve(rows);
                };
                const timer = setTimeout(() => {
                    diagnose('提示词注入超时，已跳过');
                    finish([]);
                }, 1200);
                readers.set(frame, { id, finish, jobs });
                frame.post({ type: 'prepare', id, jobs: [...jobs] });
            });
        }
        async function prepare() {
            const generation = epoch;
            rendered.clear();
            try {
                await settled();
                if (!compat.value || generation !== epoch || !core || !active.value || pending.value) return [];
                const frames = [core, ...panelFrames, ...deferredPanels];
                const rows = (await Promise.all(frames.map(readPrompts))).flat();
                if (!compat.value || generation !== epoch) return [];
                if (rows.length > 32 || rows.reduce((sum, row) => sum + row.content.length, 0) > 64000) {
                    diagnose('注入提示词超过限制，已跳过');
                    return [];
                }
                return rows;
            } finally {
                collecting.value = false;
            }
        }
        function finished(stopped) {
            // Deliver with the reply, so listeners read the final floor and can persist edits.
            if (compat.value && core) outcome = stopped ? 'stopped' : 'ended';
        }

        const context = () => ({
            floor: history.value.findLast(m => m.tavernVariables?.stat_data)?.tavernVariables
                || history.value.findLast(m => m.tavernVariables)?.tavernVariables,
            state: latestState()
        });
        function expand(text) {
            return active.value && text?.includes('{{') ? templates.expand(text, context()) : text;
        }
        function worldbook(entries) {
            if (!active.value) return entries;
            if (enhanced.value) entries = bridge.projectLibrary(entries, book.value, original.value, library.value);
            else if (compat.value) entries = bridge.projectBook(entries, book.value, original.value);
            const variables = context();
            return entries.flatMap((entry, index) => {
                if (!entry || entry.enabled === false || !entry.content) return [];
                if (entry.scope === 'global') return [{ ...entry, content: expand(entry.content) }];
                if (profile.value.mvu && /\[initvar\]/i.test(entry.comment)) return [];
                try {
                    const result = enhanced.value && rendered.get(entry.uid);
                    const content = result && result.source === entry.content
                        ? templates.expand(result.content, variables, true) : templates.render(entry.content, variables);
                    return content.trim() ? [{ ...entry, content }] : [];
                } catch (_) {
                    diagnose(`世界书 ${index + 1}：模板语法不支持，已跳过该条目`);
                    return [];
                }
            });
        }
        const status = computed(() => {
            if (!installed.value) return '未安装';
            if (!enabled.value) return '全局已关闭';
            if (!profile.value) return '当前角色卡没有启用的助手脚本';
            if (mode.value === 'native') return '原生模式 · 不运行脚本';
            if (savedGrant.value && !authorized.value) return '风险提示已更新 · 当前卡需重新授权';
            if (!authorized.value) return '未授权 · 文本模式';
            if (mode.value === 'enhanced' && !pack.enabled) return '增强环境已关闭 · 文本模式';
            if (mode.value === 'enhanced' && !enhanced.value) return '增强包或模板已更换 · 当前卡需重新授权';
            if (trouble.value) return trouble.value;
            if (pending.value) return '正在启动';
            return (active.value ? `运行中${useMvu.value ? ' · MVU' : ''}` : '已授权')
                + (enhanced.value ? ' · 增强兼容' : compat.value ? ' · 兼容层' : '')
                + (diagnostics.value.length ? ` · ${diagnostics.value.length} 项提示` : '')
                + (hasPanels.value && !remote.value ? ' · 外部面板未下载' : '');
        });
        const ui = reactive({
            installed, enabled, authorized, active, busy, pending, status, remote, hasPanels, diagnostics,
            pack, mode, enhanced, chooseMode, recommended: computed(() => profile.value?.recommendation),
            compat, toggleCompat, modifiedBook, resetBook,
            awaitingSend, cancelRequest, missing, restart: start,
            version: manifest?.version, available: computed(() => !!fingerprint.value),
            install, uninstall, toggle, authorize, toggleRemote, extensions, authorizedCards, toggleExtension,
            removeGrant: uuid => operation(() => revoke(uuid)),
            downloadPanel: url => changePanels([url]), removePanel: url => changePanels([url], true)
        });
        return { ui, mount, revoke, expand, worldbook, coveredRanges, confirmDraft, invalidate, prepare, finished, inject: bridge.inject };
    };
})();
