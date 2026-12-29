import './globals.js';
import '../../assets/js/tavern-templates.js';
import { chat, configure, eventSource, event_types, snapshot, substituteParamsExtended, unavailable } from './adapter.js';
import { surfaceApi, refreshSurface, collectPrompts, bounded } from './compat.js';
import { syncWorldbook } from './surface.js';
import { getChatMessages, setChatMessages, setChatMessage } from 'helper/src/function/chat_message';
import { errorCatched, getMessageId } from 'helper/src/function/util';
import * as variables from 'helper/src/function/variables';
import * as events from 'helper/src/function/event';
import { createMvu } from 'mvu/src/function/global/index';
import { initCheck } from 'mvu/src/function/initvar/variable_init';
import { handleVariablesInMessage } from 'mvu/src/function/update_variables';
import { registerMvuSchema } from 'resource/util/mvu_zod';

const { tavern_events: names } = events;
Object.assign(event_types, names);
const bound = module => Object.fromEntries(Object.entries(module)
    .filter(([key]) => key.startsWith('_')).map(([key, fn]) => [key.slice(1), fn.bind(window)]));
let send, data, writing = false, scheduled = false, stateToken, scriptIndex, degraded = false;
let pendingResult, deliveredReply, savedState;
const touched = new Map();
let engine;
export function useEngine(value) { engine = value; }
const currentId = () => chat.length - 1;
const warning = (stage = 'script') => {
    degraded = true;
    send({ type: 'warning', stage, index: scriptIndex });
};
function configureState(state) {
    savedState = JSON.stringify(state);
    configure({ ...data, state }, persist, () => warning('event'));
    engine?.configure();
}

// The upstream APIs expose both mutable slots and whole-array replacement.
// Record a baseline only for floors accessed since the last save or sync.
function trackFloor(message, index, slots) {
    const touch = () => {
        if (!touched.has(index)) touched.set(index, JSON.stringify(slots[message.swipe_id] || {}));
    };
    Object.defineProperty(message, 'variables', {
        enumerable: true,
        get() { touch(); return slots; },
        set(value) { touch(); slots = value; }
    });
    return message;
}

function persist() {
    if (writing || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
        scheduled = false;
        if (writing) return;
        const floors = [];
        for (const [index, previous] of touched) {
            const msg = chat[index];
            if (!msg) continue;
            const floor = msg.variables?.[msg.swipe_id] || {};
            if (JSON.stringify(floor) !== previous) floors.push([index, floor]);
        }
        touched.clear();
        const state = snapshot();
        const serialized = JSON.stringify(state);
        if (!floors.length && savedState === serialized) return;
        savedState = serialized;
        const token = crypto.randomUUID();
        send({ type: 'save', base: stateToken, token, json: JSON.stringify({ state, floors }) });
        stateToken = token;
    });
}

function expose() {
    const substitute = text => window.RPHubTavernTemplates.expand(substituteParamsExtended(text), {
        floor: chat.length ? variables.getVariables({ type: 'message' }) : {}, state: snapshot()
    }, true);
    const helper = {
        ...bound(variables), ...bound(events), registerVariableSchema: variables.registerVariableSchema,
        updateVariablesWith(updater, option) {
            const revision = data.revision;
            const original = helper.getVariables(option);
            const result = updater(klona(original));
            const apply = value => {
                if (revision !== data.revision || !_.isEqual(original, helper.getVariables(option))) {
                    throw Error('变量或楼层已更新，请重新读取');
                }
                helper.replaceVariables(value, option);
                return value;
            };
            return typeof result?.then === 'function' ? Promise.resolve(result).then(apply) : apply(result);
        },
        tavern_events: names, iframe_events: events.iframe_events,
        getChatMessages: (range, options = {}) => getChatMessages(range, {
            ...options, include_swipes: options.include_swipes ?? options.include_swipe
        }),
        getCurrentMessageId: currentId, getLastMessageId: currentId, getMessageId, errorCatched,
        getIframeName: () => `TH-message--${currentId()}--0`,
        getScriptId: () => 'card', getTavernHelperVersion: () => data.version,
        substitudeMacros: substitute, substituteMacros: substitute,
        ...surfaceApi(data, send, substitute),
        waitGlobalInitialized: async key => window[key] ?? unavailable(),
        setChatMessage: async (fields, id, options = {}) => {
            const index = options.swipe_id;
            const text = typeof fields === 'string' ? fields : fields.message;
            if (id !== 0 || !data.canSwipe || !Number.isInteger(index) || index < 0
                || index >= data.openings.length || text !== data.openings[index]) return unavailable();
            writing = true;
            try { await setChatMessage(fields, id, options); }
            finally { writing = false; }
            send({ type: 'swipe', index });
        },
        // MVU updates its private message copy. The host persists only variables.
        setChatMessages: async (messages, options) => {
            if (!writing && messages.some(m => Object.keys(m).some(k => !['message_id', 'data'].includes(k)))) {
                return unavailable();
            }
            await setChatMessages(messages, options);
        },
        createChatMessages: async messages => {
            if (messages.length !== 1 || typeof messages[0].message !== 'string') return unavailable();
            const { role, message } = messages[0];
            if (role === 'user') send({ type: 'draft', text: message });
            else if (role === 'assistant' && message === deliveredReply) {
                // RP-Hub already appended this response during the confirmed turn.
                deliveredReply = undefined;
            } else return unavailable();
        },
        generate: async options => {
            if (!data.panel || pendingResult || typeof options?.user_input !== 'string') return unavailable();
            return new Promise((resolve, reject) => {
                pendingResult = { resolve, reject };
                send({ type: 'generate', text: options.user_input });
            });
        }
    };
    Object.assign(window, helper, {
        TavernHelper: helper, Mvu: data.mvu ? createMvu() : undefined, registerMvuSchema,
        toastr: { error: () => warning(data.panel ? 'script' : 'mvu'),
            warning: () => warning(data.panel ? 'script' : 'mvu'), info() {}, success() {} }
    });
    Object.assign(window.SillyTavern, { eventSource, event_types, name1: data.user, name2: data.name });
    window.SillyTavern.getContext = () => window.SillyTavern;
}

function run(source, module = true) {
    // Static imports have no network access. Map only the dependencies in the local package.
    const script = document.createElement('script');
    if (module) script.type = 'module';
    script.textContent = source
        .replace(/import\s*\{\s*registerMvuSchema\s*\}\s*from\s*['"]https:\/\/(?:cdn|testingcf)\.jsdelivr\.net\/gh\/StageDog\/tavern_resource(?:@[\w.-]+)?\/dist\/util\/mvu_zod\.js['"];?/g, '')
        .replace(/import\s*\{\s*createPinia\s+as\s+(\w+)\s*\}\s*from\s*['"]https:\/\/(?:cdn|testingcf)\.jsdelivr\.net\/npm\/pinia\/\+esm['"];?/g,
            'const $1=Pinia.createPinia;');
    if (data.panel) script.textContent = script.textContent.replace(/\bwindow\.parent\b/g, 'window.RPHubDraftTarget');
    // Inline modules do not fire a load event in Chromium.
    const loaded = module ? new Promise(resolve => {
        const done = `module-${crypto.randomUUID()}`;
        const finish = () => {
            clearTimeout(timer);
            removeEventListener(done, finish);
            resolve();
        };
        const timer = setTimeout(() => { warning('timeout'); finish(); }, 3000);
        addEventListener(done, finish);
        script.textContent += `\n;window.dispatchEvent(new Event('${done}'));`;
        script.onerror = () => { warning(); finish(); };
    }) : Promise.resolve();
    document.body.append(script);
    return loaded;
}

function bindCaptures(doc, captures) {
    const token = /\$(\d{1,2}|&)/g;
    const value = key => captures[key === '&' ? 0 : Number(key)] ?? '';
    const unsupported = () => { throw Object.assign(Error('Unsafe capture context'), { stage: 'binding' }); };
    for (const el of doc.querySelectorAll('*')) {
        for (const { name, value: attr } of [...el.attributes]) {
            if (!/\$(?:\d|&)/.test(attr)) continue;
            // Support legacy buttons without interpolating user text into JS.
            const button = attr.match(/^\s*setInput\(\s*(['"])\$(\d{1,2}|&)\1\s*\);?\s*$/);
            if (name !== 'onclick' || !button || !el.matches('button')) unsupported();
            el.removeAttribute(name);
            el.addEventListener('click', () => send({ type: 'draft', text: value(button[2]) }));
        }
    }
    const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
        if (!/\$(?:\d|&)/.test(node.data)) continue;
        if (!node.parentElement?.closest('body') || node.parentElement.closest('script,style,svg,math,template,noscript')) unsupported();
        node.data = node.data.replace(token, (_, key) => value(key));
    }
}

// Opaque iframes cannot use the browser's Storage. Theme preferences live only
// for the lifetime of this panel and never read or write host storage.
function transientStorage() {
    const entries = new Map();
    return {
        get length() { return entries.size; },
        key: i => [...entries.keys()][i] ?? null,
        getItem: key => entries.get(String(key)) ?? null,
        setItem(key, value) { entries.set(String(key), String(value)); },
        removeItem(key) { entries.delete(String(key)); },
        clear() { entries.clear(); }
    };
}

async function mountPanel({ html, captures }) {
    if (!engine) for (const key of ['localStorage', 'sessionStorage']) Object.defineProperty(window, key, { value: transientStorage() });
    // Older option panels use parent.$('#send_textarea').val(...).trigger('input').
    // Keep their target detached, write-only with respect to the app's actual draft.
    const draft = document.createElement('textarea');
    const select = selector => $(selector === '#send_textarea' ? draft : []);
    $(draft).on('input change', () => send({ type: 'draft', text: draft.value }));
    window.RPHubDraftTarget = {
        $: select, jQuery: select, document: { getElementById: id => id === 'send_textarea' ? draft : null },
        TavernHelper: window.TavernHelper, SillyTavern: window.SillyTavern
    };
    if (engine) html = engine.preparePanel(html);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    if (engine) {
        const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
        for (let node; (node = walker.nextNode());) {
            if (node.data.includes('{{') && !node.parentElement.closest('script,style,svg,math,template,noscript')) {
                node.data = TavernHelper.substituteMacros(node.data);
            }
        }
    }
    if (captures) bindCaptures(doc, captures);
    const scripts = [...doc.querySelectorAll('script')];
    doc.querySelectorAll('script,base,meta,link,iframe,object,embed').forEach(node => node.remove());
    document.head.append(...doc.head.querySelectorAll('style'));
    document.body.className = doc.body.className;
    document.body.style.cssText = doc.body.style.cssText;
    document.body.replaceChildren(...doc.body.childNodes);
    engine?.attachPanel();
    for (const script of scripts) {
        if (script.src && !(engine && data.modules?.[script.src])) warning('dependency');
        else await run(script.src ? data.modules[script.src] : script.textContent, script.type === 'module');
    }
    await new Promise(resolve => $(() => resolve()));
    new ResizeObserver(() => send({ type: 'height', height: Math.ceil(document.body.getBoundingClientRect().height) }))
        .observe(document.body);
}

async function update(messages, boot, from = 0, outcome) {
    writing = true;
    const previous = chat.splice(from);
    engine?.renderChat(from);
    touched.clear();
    let invalidated = false;
    for (const [offset, msg] of messages.entries()) {
        const i = from + offset;
        const first = !i && data.opening >= 0;
        const swipe = first ? data.opening : 0;
        const old = previous[offset];
        const replaced = old?.id && msg.id && old.id !== msg.id;
        const changed = old && old.original !== msg.text;
        invalidated ||= !!changed || !!replaced;
        const floor = invalidated ? {} : msg.floor || {};
        const swipes = first ? data.openings.slice() : [msg.text];
        chat.push(trackFloor({
            id: msg.id, original: msg.text, name: msg.name, mes: msg.text, is_user: msg.role === 'user',
            is_system: msg.role === 'system', extra: msg.role === 'system' ? { type: 'narrator' } : {},
            swipes, swipe_id: swipe
        }, i, swipes.map((_, n) => n === swipe ? floor : {})));
        engine?.renderChat(i);
        if (data.panel) continue;
        if (boot && i === 0) {
            for (const script of data.scripts) {
                scriptIndex = script.index;
                await run(script.source);
            }
            // Run jQuery ready callbacks (including Zod schema registration) before initCheck.
            await new Promise(resolve => $(() => resolve()));
            scriptIndex = undefined;
        }
        if (data.mvu && !floor.stat_data && msg.role !== 'system') {
            try {
                if (i === 0) await initCheck();
                else await handleVariablesInMessage(i);
            } catch (_) { warning('mvu'); }
        }
        if (!boot && (!old || changed || replaced)) {
            await eventSource.emit(changed && !replaced ? names.MESSAGE_EDITED :
                msg.role === 'user' ? names.MESSAGE_SENT : names.MESSAGE_RECEIVED, i);
            await eventSource.emit(msg.role === 'user' ? names.USER_MESSAGE_RENDERED : names.CHARACTER_MESSAGE_RENDERED, i);
        }
    }
    if (previous.length > messages.length) await eventSource.emit(names.MESSAGE_DELETED, chat.length);
    if (outcome && data.compat) {
        try {
            await bounded(outcome === 'stopped' ? eventSource.emit(names.GENERATION_STOPPED)
                : eventSource.emit(names.GENERATION_ENDED, currentId()));
        } catch { warning('event'); }
    }
    if (boot && !data.panel) {
        await eventSource.emit(names.APP_READY);
        await eventSource.emit(names.CHAT_CHANGED, 'current');
        if (data.opening > 0) await eventSource.emit(names.MESSAGE_SWIPED, 0);
    }
    writing = false;
    if (!data.panel) persist();
}

function connect(event) {
    if (event.source !== parent || event.data?.type !== 'boot' || !event.ports[0]) return;
    removeEventListener('message', connect);
    const port = event.ports[0];
    data = event.data;
    stateToken = data.stateToken;
    send = value => port.postMessage({ ...value, revision: data.revision });
    addEventListener('error', () => warning());
    addEventListener('unhandledrejection', () => warning());
    configureState(data.state);
    expose();
    const failure = error => {
        engine?.report(error);
        send({ type: 'failure', stage: error?.stage });
    };
    let task = (async () => {
        if (Boolean(data.enhanced) !== Boolean(engine)) throw Error('Runtime mismatch');
        if (engine) await engine.initialize(data, send, transientStorage);
        await update(data.messages, true);
        delete data.messages;
        if (data.panel) await mountPanel(data.panel);
        send({ type: 'ready', degraded, enhanced: !!engine });
    })().catch(failure);
    port.onmessage = ({ data: next }) => {
        // An upstream updater can await this response inside a queued listener.
        if (next.type === 'book') {
            syncWorldbook(next.book, next.bookVersion, next);
            return;
        }
        if (next.type === 'surface') {
            refreshSurface(data, next.compat);
            return;
        }
        if (next.type === 'result') {
            if (!pendingResult) return;
            if (next.cancelled) pendingResult.reject(Error('RP-Hub：请求已取消，草稿未自动发送'));
            else {
                deliveredReply = next.text;
                pendingResult.resolve(deliveredReply);
            }
            pendingResult = null;
            return;
        }
        task = task.then(async () => {
            if (next.type === 'prepare' && data.compat) {
                try {
                    const rendering = next.jobs?.length && engine ? engine.renderTemplates(next.jobs, {
                        user: data.user, name: data.name, state: JSON.parse(JSON.stringify(snapshot())),
                        floor: chat.findLast(m => m.variables?.[m.swipe_id]?.stat_data)?.variables?.find(v => v.stat_data)
                            ?? variables.getVariables({ type: 'message' })
                    }) : [];
                    const json = await bounded(collectPrompts(TavernHelper.substituteMacros));
                    send({ type: 'prepared', id: next.id, json, rendered: await rendering });
                } catch {
                    warning('event');
                    send({ type: 'prepared', id: next.id, json: '[]' });
                }
                return;
            }
            data.revision = next.revision;
            stateToken = next.stateToken;
            configureState(next.state);
            if (next.type === 'sync') {
                const previous = variables.getVariables({ type: 'message' });
                writing = true;
                for (const [i, floor] of next.floors) chat[i].variables[chat[i].swipe_id] = floor;
                touched.clear();
                writing = false;
                const current = variables.getVariables({ type: 'message' });
                if (data.mvu && !_.isEqual(previous, current)) {
                    await eventSource.emit(Mvu.events.VARIABLE_UPDATE_ENDED, current, previous);
                }
                await eventSource.emit(names.MESSAGE_UPDATED, currentId());
            } else {
                data.canSwipe = next.canSwipe;
                if (next.book) syncWorldbook(next.book, next.bookVersion, undefined, next.library);
                await update(next.messages, false, next.from, next.outcome);
                send({ type: 'ready' });
            }
        }).catch(failure);
    };
}
addEventListener('message', connect);
