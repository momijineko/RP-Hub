import { chat_metadata, extension_settings, saveChatConditional, eventSource, event_types } from './adapter.js';
import { characters, power_user, user_avatar, oai_settings, getCharLorebooks, getCurrentChatId,
    extension_prompts, setExtensionPrompt, setupSurface, syncWorldbook, loadWorldInfo, uuidv4, guardedEdit } from './surface.js';
import { getWorldbookNames, getGlobalWorldbookNames, getCharWorldbookNames, getChatWorldbookName,
    getWorldbook, replaceWorldbook, updateWorldbookWith, createWorldbookEntries, deleteWorldbookEntries }
    from 'helper/src/function/worldbook';
import * as lore from 'helper/src/function/lorebook_entry';
import { getCharacter, getCharacterNames, getCharacterIds, getCurrentCharacterName, getCurrentCharacterId }
    from 'helper/src/function/character';
import { getPersona, getPersonaNames, getPersonaIds, getCurrentPersonaName, getCurrentPersonaId }
    from 'helper/src/function/persona';
import { getPreset, getLoadedPresetName, getPresetNames, fromPreset, default_preset,
    isPresetNormalPrompt, isPresetPlaceholderPrompt, isPresetSystemPrompt } from 'helper/src/function/preset';
import { getTavernRegexes } from 'helper/src/function/tavern_regex';
import { injectPrompts, uninjectPrompts } from 'helper/src/function/inject';
import { triggerSlash } from 'helper/src/function/slash';
import { getVariables, replaceVariables } from 'helper/src/function/variables';

function setIdentity(data, info) {
    const { name, openings, user } = data;
    const fields = { ...info.character, name, first_mes: openings[0] || '', alternate_greetings: openings.slice(1),
        extensions: { world: 'card', regex_scripts: info.regex, tavern_helper: { scripts: [], variables: data.variables || {} } } };
    characters[0] = { ...fields, avatar: 'current.png', chat: 'current', data: fields };
    power_user.personas = { [user_avatar]: user };
    power_user.persona_descriptions = { [user_avatar]: { description: info.description } };
    const preset = klona(default_preset);
    preset.prompts = info.prompts;
    Object.assign(preset.settings, info.settings);
    Object.assign(oai_settings, fromPreset(preset));
}

// Parse the whole pipeline before performing an action. Values are data, never commands.
function commandParts(command) {
    if (typeof command !== 'string' || command.length > 16000) throw Error('无效的命令');
    const parts = command.split(/(?<!\\)\|/);
    if (parts.length > 32) throw Error('命令过长');
    return parts.map(part => {
        const match = part.trim().match(/^\/([a-z]+)(?:\s+([\s\S]*))?$/i);
        if (!match) throw Error('不支持的命令语法');
        const name = match[1].toLowerCase(), arg = (match[2] || '').replace(/\\\|/g, '|');
        if (['pass', 'send', 'setinput'].includes(name)) return { name, arg };
        const op = name.match(/^(get|set|add|inc|dec|flush)(global)?var$/);
        const variable = arg.match(/^(?:key=)?([^\s=]{1,128})(?:\s+([\s\S]*))?$/);
        if (!op || !variable || ['__proto__', 'prototype', 'constructor'].includes(variable[1])) {
            throw Error(`RP-Hub 不支持 /${name} 或其参数`);
        }
        return { name: op[1], type: op[2] ? 'global' : 'chat', key: variable[1], arg: variable[2] };
    });
}
function execute(command, substitute, send) {
    let pipe = '';
    for (const { name, arg, key, type } of commandParts(command)) {
        const value = arg ? substitute(arg.replace(/\{\{pipe\}\}/gi, () => pipe)) : pipe;
        if (name === 'pass') pipe = value;
        else if (!type) {
            pipe = value;
            send({ type: 'draft', text: value });
        } else {
            const variables = getVariables({ type });
            const old = Object.hasOwn(variables, key) ? variables[key] : '';
            if (name === 'get') {
                pipe = typeof old === 'object' ? JSON.stringify(old) : String(old);
                continue;
            }
            if (name === 'flush') delete variables[key];
            else if (name === 'set') variables[key] = value;
            else {
                const delta = name === 'inc' ? 1 : name === 'dec' ? -1 : value;
                const sum = Number(old) + Number(delta);
                variables[key] = Number.isFinite(sum) ? sum : String(old) + delta;
            }
            pipe = String(variables[key] ?? '');
            replaceVariables(variables, { type });
        }
    }
    return { isError: false, pipe };
}

export function surfaceApi(data, send, substitute) {
    syncWorldbook(data.book, data.bookVersion, undefined, data.library);
    const reads = {
        getCharWorldbookNames, getCharLorebooks, getWorldbookNames, getGlobalWorldbookNames,
        getChatWorldbookName: (name = 'current') => getChatWorldbookName(name), getLorebooks: getWorldbookNames,
        getLorebookSettings: () => ({ selected_global_lorebooks: [] }),
        getLorebookEntries: lore.getLorebookEntries, getWorldbook
    };
    if (!data.compat) return reads;
    setIdentity(data, data.compat);
    setupSurface(send, command => execute(command, substitute, send), () => data.revision);
    Object.assign(window.SillyTavern, {
        characters, characterId: '0', chatId: 'current', getCurrentChatId,
        chatMetadata: chat_metadata, extensionSettings: extension_settings, eventTypes: event_types,
        saveMetadataDebounced: saveChatConditional, substituteParams: substitute,
        extensionPrompts: extension_prompts, setExtensionPrompt, loadWorldInfo, executeSlashCommands: triggerSlash
    });
    const edits = { ...lore, replaceWorldbook, updateWorldbookWith, createWorldbookEntries, deleteWorldbookEntries };
    delete edits.getLorebookEntries;
    return {
        ...reads, ...Object.fromEntries(Object.entries(edits).map(([name, fn]) => [name, guardedEdit(fn)])),
        getCharacter: (name = 'current') => getCharacter(name), getCharacterNames, getCharacterIds,
        getCurrentCharacterId, getCurrentCharacterName, getPersona, getPersonaNames, getPersonaIds,
        getCurrentPersonaId, getCurrentPersonaName, getPreset: (name = 'in_use') => getPreset(name),
        getPresetNames, getLoadedPresetName, isPresetNormalPrompt, isPresetPlaceholderPrompt, isPresetSystemPrompt,
        getTavernRegexes: options => {
            if (options?.type === 'character') getCharLorebooks(options);
            return getTavernRegexes(options);
        },
        triggerSlash, uninjectPrompts,
        injectPrompts: (prompts, options) => injectPrompts(prompts.map(p => ({ ...p, id: p.id ?? uuidv4() })), options)
    };
}

export function refreshSurface(data, info) {
    if (data.compat && info) setIdentity(data, info);
}
export async function bounded(operation) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('事件处理超时')), 950);
    });
    try { return await Promise.race([operation, timeout]); }
    finally { clearTimeout(timer); }
}
export async function collectPrompts(substitute) {
    await eventSource.emit(event_types.GENERATION_STARTED, 'normal', {}, false);
    const result = [];
    for (const { value, position, role, depth, scan, filter } of Object.values(extension_prompts)) {
        if (!filter || await filter()) result.push({ content: substitute(value), position, role, depth, scan });
    }
    return JSON.stringify(result);
}
