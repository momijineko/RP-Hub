import { useEngine } from '../runtime.js';
import * as Popper from '@popperjs/core';
import { chat, extension_settings } from '../adapter.js';
import { oai_settings, preset_manager, bindBooks, getCharLorebooks, getChatLorebook, guardedEdit } from '../surface.js';
import { createWorldbook, createOrReplaceWorldbook, deleteWorldbook } from 'helper/src/function/worldbook';
import { executeSlashCommandsWithOptions, localFetch, registerCommands, renderChat, hljs, t } from './host.js';
import { loadEntry } from './entry.js';

let surface, root;
function libraryApi(scoped) {
    const create = guardedEdit(createWorldbook), remove = guardedEdit(deleteWorldbook);
    const current = name => { if (name !== 'current') throw Error('仅允许操作当前会话'); };
    const setChatLorebook = guardedEdit(chat => bindBooks({ chat }));
    const setCurrentCharLorebooks = guardedEdit(({ primary, additional }) => {
        const old = getCharLorebooks();
        return bindBooks({ primary: primary === undefined ? old.primary : primary, additional: additional ?? old.additional });
    });
    const getOrCreateChatLorebook = async (name = 'chat') => {
        if (getChatLorebook()) return getChatLorebook();
        await create(name);
        await setChatLorebook(name);
        return name;
    };
    Object.assign(scoped, {
        createWorldbook: create, createOrReplaceWorldbook: guardedEdit(createOrReplaceWorldbook), deleteWorldbook: remove,
        createLorebook: name => create(name), deleteLorebook: remove, getChatLorebook, setChatLorebook,
        getOrCreateChatLorebook, setCurrentCharLorebooks, getCurrentCharPrimaryLorebook: () => getCharLorebooks().primary,
        getLorebookSettings: () => ({ selected_global_lorebooks: scoped.getGlobalWorldbookNames() }),
        rebindGlobalWorldbooks: guardedEdit(global => bindBooks({ global })),
        rebindCharWorldbooks: async (name, binding) => { current(name); return setCurrentCharLorebooks(binding); },
        rebindChatWorldbook: async (name, book) => { current(name); return setChatLorebook(book); },
        getOrCreateChatWorldbook: async (name = 'current', book) => { current(name); return getOrCreateChatLorebook(book); }
    });
}
function configure() {
    // Do not restore an extension's autostart settings from a chat snapshot.
    Object.defineProperties(extension_settings, {
        character_allowed_regex: { value: ['current.png'], configurable: true },
        disabledExtensions: { value: [], configurable: true },
        tavern_helper: { configurable: true, writable: true, value: {
            audio: { enabled: false }, script: { enabled: { global: false } }, macro: { enabled: false },
            optimize: { disable_incompatible_option: false, better_message_to_load: false,
                better_character_update: false, better_character_export: false, better_character_deletion: false,
                force_recommended_worldbook_global_settings: false, save_preset_when_saving_preset_entries: false,
                maximize_preset_context_length: false }
        } }
    });
}

async function initialize(data, send, storage) {
    if (!data.compat) throw Error('Enhanced mode requires a card grant');
    for (const key of ['localStorage', 'sessionStorage']) Object.defineProperty(window, key, { value: storage() });
    root = document.createElement('div');
    root.hidden = true;
    root.id = 'sheld';
    root.innerHTML = `<div id="extensions_settings"></div><div id="extensions_settings2"></div>
        <div id="chat"></div><form id="send_form"><textarea id="send_textarea"></textarea>
        <button type="button" id="send_but"></button></form><div id="qr--bar"></div>`;
    document.body.append(root);
    const draft = () => send({ type: 'draft', text: $(root).find('#send_textarea').val() });
    $('#send_textarea').on('input change', draft);
    $('#send_but').on('click', draft);
    Object.assign(preset_manager, { apiId: 'openai', getSelectedPreset: () => 0,
        getPresetList: () => ({ presets: [oai_settings], preset_names: ['RP-Hub'] }),
        readPresetExtensionField: ({ path }) => oai_settings.extensions?.[path] });
    Object.assign(window, {
        Popper, hljs, t, fetch: localFetch,
        __TAURITAVERN__: { api: { chatSurface: {
            protocolVersion: 1, isManagedOwnershipRequired: () => true,
            registerParticipant(value) {
                surface = value;
                return { fault: () => send({ type: 'warning', stage: 'render' }) };
            }
        } } }
    });
    registerCommands(send, data);
    if (data.modules && Object.keys(data.modules).length) {
        const imports = {};
        for (const [url, source] of Object.entries(data.modules)) {
            imports[url] = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
        }
        const map = document.createElement('script');
        map.type = 'importmap';
        map.textContent = JSON.stringify({ imports });
        document.head.append(map);
    }
    const scoped = window.TavernHelper;
    const { activateTauriTavernChatSurface } = await loadEntry(data.entry);
    delete data.entry;
    await new Promise(resolve => $(() => resolve()));
    const original = window.TavernHelper;
    if (original === scoped || original.getTavernHelperVersion() !== data.version
        || original.getTavernVersion() !== __COMPAT_VERSION__ || !document.querySelector('#tavern_helper[data-v-app]')) {
        throw Error('Original Tavern Helper failed to mount');
    }
    activateTauriTavernChatSurface();
    if (typeof surface?.prepareContent !== 'function' || typeof surface?.didCommitContent !== 'function'
        || typeof original.triggerSlash !== 'function' || typeof original.formatAsTavernRegexedString !== 'function') {
        throw Error('Missing helper interfaces');
    }
    // The full entry registers its stores and commands, but only scoped APIs go to card scripts.
    for (const key of ['getFrontendVersion', 'getTavernHelperVersion', 'getTavernVersion', 'triggerSlash',
        'triggerSlashWithResult', 'registerMacroLike', 'unregisterMacroLike', 'formatAsTavernRegexedString',
        'formatAsDisplayedMessage', 'getCharAvatarPath', 'getPersonaAvatarPath',
        'getCharData', 'initializeGlobal', 'waitGlobalInitialized', 'getExtensionType', 'isInstalledExtension',
        'getTavernHelperExtensionId', 'isAdmin']) {
        if (typeof original[key] === 'function') scoped[key] = original[key];
    }
    libraryApi(scoped);
    scoped.retrieveDisplayedMessage = id => $(root).find(`#chat > .mes[mesid="${Number(id)}"] .mes_text`);
    Object.assign(window, scoped, { TavernHelper: scoped, executeSlashCommandsWithOptions });
}

function preparePanel(html) {
    const content = document.createElement('div'), pre = document.createElement('pre');
    pre.textContent = html;
    content.append(pre);
    let claimed;
    const context = { content, mesid: chat.length - 1 };
    // The participant detects frontends, but never merges variables into executable markup.
    // The final mount stays in our sandbox rather than creating same-origin child frames.
    surface.prepareContent(context, { claim(node) { claimed = node.textContent; } });
    surface.didCommitContent(context);
    return claimed ?? html;
}

function attachPanel() {
    // Panels expect a separate parent document. Their own button and form queries
    // must not accidentally select controls from the hidden helper settings.
    const parentDoc = document.implementation.createHTMLDocument('SillyTavern');
    parentDoc.body.append(root);
    const select = (selector, context) => window.$(selector, context || parentDoc);
    Object.assign(window.RPHubDraftTarget, { $: select, jQuery: select, document: parentDoc });
}
async function renderTemplates(jobs, context) {
    const url = URL.createObjectURL(new Blob([__TEMPLATE_WORKER__], { type: 'text/javascript' }));
    let worker, timer;
    try {
        worker = new Worker(url);
        return await new Promise(resolve => {
            timer = setTimeout(() => resolve([]), 750);
            worker.onmessage = ({ data }) => resolve(data);
            worker.onerror = () => resolve([]);
            worker.postMessage({ jobs, ...context });
        });
    } finally {
        clearTimeout(timer);
        worker?.terminate();
        URL.revokeObjectURL(url);
    }
}
useEngine({ initialize, configure, renderChat, preparePanel, attachPanel, renderTemplates,
    report: error => console.error('Enhanced runtime:', error?.message, error?.stack?.slice(0, 400)) });
