// Imports used by the upstream browser bundles. All values here belong to one opaque iframe.
import { chat, chat_metadata, name1, name2, extension_settings, unavailable, saveChatConditional } from '../adapter.js';
import { characters, oai_settings, power_user, preset_manager, loadWorldInfo, world_names } from '../surface.js';
import { SlashCommandParser } from 'st:scripts/slash-commands/SlashCommandParser.js';
import { SlashCommandAbortController } from 'st:scripts/slash-commands/SlashCommandAbortController.js';
import { SlashCommand } from 'st:scripts/slash-commands/SlashCommand.js';
import { SlashCommandScope } from 'st:scripts/slash-commands/SlashCommandScope.js';
import { SlashCommandClosure } from 'st:scripts/slash-commands/SlashCommandClosure.js';
import { SlashCommandNamedArgument, SlashCommandArgument, ARGUMENT_TYPE } from 'st:scripts/slash-commands/SlashCommandArgument.js';
import { getMessagesCallback, runCallback, abortCallback, delayCallback } from 'st-actions';
import { registerVariableCommands } from 'st:scripts/variables.js';
import { getRegexedString, regex_placement } from 'st:scripts/extensions/regex/engine.js';
import lodash from 'lodash';

export * from 'st-utils';
export { chat, chat_metadata, extension_settings, name1, name2, saveChatConditional, eventSource, event_types,
    saveSettingsDebounced, saveMetadataDebounced, system_message_types } from '../adapter.js';
export { characters, this_chid, user_avatar, unshallowCharacter, world_names, selected_world_info,
    getWorldInfoSettings, loadWorldInfo, saveWorldInfo, parseRegexFromString, extension_prompts, setExtensionPrompt,
    getCurrentChatId, persona_description_positions, power_user, oai_settings } from '../surface.js';
export { getRegexedString, regex_placement, lodash };

export const getContext = () => window.SillyTavern;
export const getCurrentLocale = () => 'zh-CN';
export const t = (strings, ...values) => typeof strings === 'string' ? strings : String.raw(strings, ...values);
export const isMobile = () => innerWidth <= 600;
export const isAdmin = () => false;
export const getLastMessageId = ({ filter = () => true } = {}) => {
    const i = chat.findLastIndex(filter);
    return i === -1 ? null : i;
};
export const getCharacterCardFields = () => characters[0].data;
export const getUserAvatars = async () => ['user.png'];
export const getUserAvatar = () => 'user.png';
export const getThumbnailUrl = (type, name) => `/${type}?file=${encodeURIComponent(name)}`;
export const getRequestHeaders = () => ({ 'Content-Type': 'application/json' });
export const getPresetManager = () => preset_manager;
export const main_api = 'openai', online_status = 'no_connection', is_send_press = false;
export const MAX_INJECTION_DEPTH = 10000, default_avatar = 'current.png', default_user_avatar = 'user.png';
export const system_avatar = '', neutralCharacterName = '', groups = [], getGroupMembers = () => [], tags = [], tag_map = {};
export const getGroupNames = () => [], getTagsList = () => [], searchCharByName = name => characters.find(c => c.name === name);
export const extension_prompt_roles = { SYSTEM: 0, USER: 1, ASSISTANT: 2 };
export const extension_prompt_types = { NONE: -1, IN_PROMPT: 0, IN_CHAT: 1 };
export const extensionTypes = { 'third-party/JS-Slash-Runner': 'local' };
export const DEFAULT_DEPTH = 4, DEFAULT_WEIGHT = 100, METADATA_KEY = 'world_info', world_info = { globalSelect: [] };
export const world_info_include_names = true, wi_anchor_position = { before: 0, after: 1 };
export const world_info_logic = { AND_ANY: 0, NOT_ALL: 1, NOT_ANY: 2, AND_ALL: 3 };
export const world_info_position = { before: 0, after: 1, ANTop: 2, ANBottom: 3, atDepth: 4, EMTop: 5, EMBottom: 6 };
export const newWorldInfoEntryTemplate = {}, proxies = [], promptManager = {}, NOTE_MODULE_NAME = 'authors_note';
export const metadata_keys = {}, POPUP_TYPE = {}, chat_completion_sources = {};
export const openai_max_stop_strings = 0, getCustomStoppingStrings = () => [];
export const hljs = { registerLanguage() {}, highlightElement() {} };
export const onboardingExperimentalMacroEngine = () => {};
export const DOMPurify = { sanitize: unavailable }, showdown = {};
export const getMaxContextSize = () => oai_settings.openai_max_context;
export const countOccurrences = (text, token) => text.split(token).length - 1;
export const isOdd = n => n % 2 !== 0;
export const getExtensionPromptRoleByName = name => extension_prompt_roles[name.toUpperCase()];
const macros = new Map();
export const MacrosParser = {
    getAllMacros: () => [...macros.keys()].map(name => ({ name })),
    registerMacro: (name, fn) => macros.set(name.toLowerCase(), fn),
    unregisterMacro: name => macros.delete(name.toLowerCase())
};
export const MacroRegistry = MacrosParser;
export function substituteParams(text) {
    return window.TavernHelper.substituteMacros(String(text).replace(/\{\{(\w+)\}\}/g,
        (raw, name) => macros.get(name.toLowerCase())?.() ?? raw));
}
export { substituteParams as substituteParamsExtended };
export function messageFormatting(text) {
    const node = document.createElement('div');
    node.textContent = substituteParams(text);
    return node.innerHTML.replace(/\r?\n/g, '<br>');
}
export function renderChat(from = 0) {
    const node = document.getElementById('chat');
    if (!node) return;
    while (node.children.length > from) node.lastChild.remove();
    for (let i = from; i < chat.length; i++) {
        const item = chat[i], row = document.createElement('div');
        row.className = 'mes';
        row.setAttribute('mesid', i);
        row.setAttribute('is_user', !!item.is_user);
        row.setAttribute('is_system', !!item.is_system);
        row.innerHTML = '<div class="mes_block"><span class="ch_name"></span><div class="mes_text"></div><div class="mes_buttons"></div></div>';
        row.querySelector('.ch_name').textContent = item.name || (item.is_user ? name1 : name2);
        row.querySelector('.mes_text').textContent = item.mes;
        node.append(row);
    }
}
export const redisplayChat = () => renderChat();
export const saveMetadata = saveChatConditional;
export const showSwipeButtons = () => {};
export const reloadMarkdownProcessor = () => {};
export const setWorldInfoButtonClass = () => {};

// Never let helper internals reach a real server, including the extension update check.
export async function localFetch(input, options = {}) {
    const path = typeof input === 'string' ? input : input.url;
    if (path === 'https://gitlab.com/api/v4/projects/novi028%2FJS-Slash-Runner/repository/files/manifest.json/raw?ref=main') {
        return Response.json({ version: __HELPER_VERSION__ });
    }
    if (path === '/version') return Response.json({ pkgVersion: __ST_VERSION__ });
    if (path === '/api/settings/get') return Response.json({ world_names, settings: JSON.stringify({ extension_settings }) });
    if (path === '/api/worldinfo/get' && JSON.parse(options.body || '{}').name === 'card') {
        return Response.json(await loadWorldInfo('card'));
    }
    if (path === '/api/characters/all') return Response.json(characters);
    if (path === '/api/avatars/get') return Response.json(['user.png']);
    if (path === '/api/extensions/version') return Response.json({ isUpToDate: true });
    return Response.json({ error: 'Unavailable offline' }, { status: 403 });
}

export async function executeSlashCommandsWithOptions(text, options = {}) {
    if (typeof text !== 'string' || text.length > 16000) throw Error('无效的命令');
    const abort = options.abortController ?? new SlashCommandAbortController();
    const closure = new SlashCommandParser().parse(text, true, options.parserFlags, abort, options.debugController);
    closure.scope.parent = options.scope ?? null;
    closure.onProgress = options.onProgress;
    if (options.source) closure.source = options.source;
    if (closure.commandCount > 128) throw Error('命令过长');
    const timer = setTimeout(() => abort.abort('命令超时'), 3000);
    try {
        const result = await closure.execute();
        if (result.isAborted) throw Error('命令已中止');
        return result;
    } finally { clearTimeout(timer); }
}
export function registerCommands(send) {
    power_user.stscript = { parser: { flags: {} } };
    registerVariableCommands();
    for (const command of new Set(Object.values(SlashCommandParser.commands))) {
        if (!command.name.includes('var')) continue;
        const original = command.callback;
        command.callback = (args, value) => {
            if ([args.key ?? value, args.index].some(k => ['constructor', '__proto__', 'prototype'].includes(k))) {
                throw Error('无效的变量名');
            }
            return original(args, value);
        };
    }
    for (const [name, callback] of Object.entries({
        messages: getMessagesCallback, setinput: (_, value) => {
            send({ type: 'draft', text: value || '' });
            return value;
        }, run: runCallback, abort: abortCallback,
        delay: (args, value) => delayCallback(args, Math.min(3000, Number(value))), pass: (_, value) => value
    })) SlashCommandParser.addCommandObject(SlashCommand.fromProps({ name, callback }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'send', callback: (_, value) => {
            send({ type: 'draft', text: value });
            return value;
        }
    }));
    Object.assign(getContext(), { SlashCommandParser, SlashCommand, SlashCommandScope, SlashCommandClosure,
        SlashCommandNamedArgument, SlashCommandArgument, ARGUMENT_TYPE, SlashCommandAbortController,
        executeSlashCommands: executeSlashCommandsWithOptions,
        executeSlashCommandsWithOptions, getRegexedString, regex_placement, getRequestHeaders, getPresetManager,
        getCharacterCardFields, getLastMessageId, messageFormatting, saveSettingsDebounced: saveChatConditional,
        getThumbnailUrl, powerUserSettings: power_user, mainApi: main_api, name1, name2, chatMetadata: chat_metadata });
}

// These imports are only needed by upstream settings, model, file and admin actions.
// Fail explicitly rather than suggesting a write succeeded.
export { unavailable as Generate, unavailable as activateSendButtons, unavailable as addOneMessage,
    unavailable as baseChatReplace, unavailable as cleanUpMessage, unavailable as clearChat,
    unavailable as deactivateSendButtons, unavailable as deleteCharacter, unavailable as getBiasStrings,
    unavailable as getCharacters, unavailable as getOneCharacter, unavailable as getPastCharacterChats,
    unavailable as parseMesExamples, unavailable as printCharacters, unavailable as printMessages,
    unavailable as reloadCurrentChat, unavailable as saveCharacterDebounced, unavailable as saveSettings,
    unavailable as scrollChatToBottom, unavailable as selectCharacterById, unavailable as setGenerationProgress,
    unavailable as setUserName, unavailable as stopGeneration, unavailable as convertCharacterBook,
    unavailable as createNewWorldInfo, unavailable as deleteWorldInfo, unavailable as getWorldInfoPrompt,
    unavailable as ChatCompletion, unavailable as Message, unavailable as MessageCollection,
    unavailable as getChatCompletionModel, unavailable as getStreamingReply, unavailable as isImageInliningSupported,
    unavailable as prepareOpenAIMessages, unavailable as sendOpenAIRequest, unavailable as setOpenAIMessageExamples,
    unavailable as setOpenAIMessages, unavailable as setupChatCompletionPromptManager, unavailable as tryParseStreamingError,
    unavailable as flushEphemeralStoppingStrings, unavailable as favsToHotswap, unavailable as shouldWIAddPrompt,
    unavailable as Prompt, unavailable as PromptCollection, unavailable as extractReasoningFromData,
    unavailable as getEventSourceStream, unavailable as setUserAvatar, unavailable as callGenericPopup,
    unavailable as getTokenCountAsync, unavailable as sendSystemMessage, unavailable as writeExtensionField,
    unavailable as download, unavailable as ensureImageFormatSupported, unavailable as getBase64Async,
    unavailable as getCharaFilename, unavailable as getImageSizeFromDataURL, unavailable as getSanitizedFilename,
    unavailable as showFontAwesomePicker, unavailable as createGenerationParameters, unavailable as renderTemplateAsync,
    unavailable as findUnclosedScopes, unavailable as buildMacroAutoCompleteResult, unavailable as formatMacroSignature,
    unavailable as createSourceIndicator, unavailable as createAliasIndicator, unavailable as renderMacroDetails };
