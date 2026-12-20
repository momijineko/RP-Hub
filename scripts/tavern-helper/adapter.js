// These are the SillyTavern imports used by the selected upstream modules.
// All stores are per sandbox, including the nominally "global" variable scope.
import Emitter from 'eventemitter3';
import { reactive, watch } from 'vue';

class Events extends Emitter {
    // emit awaits listeners individually instead of calling Emitter.emit.
    once(name, listener) {
        const run = (...args) => {
            this.removeListener(name, run);
            return listener(...args);
        };
        run.original = listener;
        return this.on(name, run);
    }
    removeListener(name, listener) {
        for (const fn of this.listeners(name)) {
            if (fn.original === listener) super.removeListener(name, fn);
        }
        return super.removeListener(name, listener);
    }
    async emit(name, ...args) {
        for (const listener of this.listeners(name)) {
            try { await listener(...args); }
            catch (_) { onListenerError(); }
        }
    }
    emitAndWait(...args) { return this.emit(...args); }
    makeFirst(name, listener) {
        const others = this.listeners(name).filter(fn => fn !== listener);
        this.removeAllListeners(name);
        this.on(name, listener);
        for (const fn of others) this.on(name, fn);
    }
    makeLast(name, listener) {
        this.removeListener(name, listener);
        this.on(name, listener);
    }
}

export const eventSource = new Events();
export const chat = [];
export const chat_metadata = { variables: {} };
export const extension_settings = { variables: { global: {} } };
export const system_message_types = { NARRATOR: 'narrator' };
export const usesManagedChatSurface = true;
export const event_types = {};
export let name1, name2;
const character = reactive({ avatar: 'current', settings: { variables: {} } });
const preset = reactive({ settings: { variables: {} } });
const scripts = reactive(new Map());
const schemas = {};
export const useCharacterSettingsStore = () => character;
export const usePresetSettingsStore = () => preset;
export const useVariableSchemasStore = () => schemas;
export const useScriptIframeRuntimesStore = () => scripts;
export const _getCurrentMessageId = () => chat.length - 1;
// Official event subscriptions are keyed by the iframe name, not the latest floor.
export const _getIframeName = () => 'TH-message-current';
export const _getScriptId = () => 'card';
export const _getButtonEvent = name => `button:${name}`;
export const substituteParamsExtended = text => String(text)
    .replace(/\{\{user\}\}/gi, () => name1).replace(/\{\{char\}\}/gi, () => name2)
    .replace(/\{\{lastMessageId\}\}/gi, () => String(chat.length - 1));
const mvuSettings = { 通知: { 变量更新出错: true }, 兼容性: { 更新到聊天变量: false } };
export const useDataStore = () => ({
    settings: mvuSettings, effective_settings: mvuSettings,
    runtimes: { is_during_extra_analysis: false }, should_enable: true
});
export const tr = key => key;

let notify = () => {};
let onListenerError = () => {};
let stopWatching;
export const saveChatConditional = () => notify();
export { saveChatConditional as saveChatConditionalDebounced, saveChatConditional as saveMetadataDebounced,
    saveChatConditional as saveSettingsDebounced, saveChatConditional as refreshManagedChatSurface };

export function configure(data, changed, listenerError) {
    stopWatching?.();
    onListenerError = listenerError;
    name1 = data.user;
    name2 = data.name;
    for (const key of Object.keys(extension_settings)) delete extension_settings[key];
    Object.assign(extension_settings, { variables: { global: {} } }, data.state.extension);
    chat_metadata.variables = data.state.chat || {};
    character.settings.variables = data.state.character || data.variables || {};
    preset.settings.variables = data.state.preset || {};
    scripts.set('card', { data: data.state.script || {} });
    notify = changed;
    stopWatching = watch([character, preset, scripts], changed);
}

export function snapshot() {
    return {
        chat: chat_metadata.variables, extension: extension_settings,
        character: character.settings.variables, preset: preset.settings.variables,
        script: scripts.get('card').data
    };
}
export function unavailable() { throw new Error('Unavailable in the RP-Hub sandbox'); }
export { unavailable as invokeExtraModelWithStrategy, unavailable as addOneMessage,
    unavailable as showSwipeButtons, unavailable as reloadCurrentChat, unavailable as messageFormatting,
    unavailable as refreshOneMessage, unavailable as auditChatMessages };

export * from './surface.js';
// Not linked by the read-only APIs. Keep upstream write-only dependencies inert.
export { unavailable as default, unavailable as serialize, unavailable as clearChat,
    unavailable as deleteCharacter, unavailable as getCharacters, unavailable as getOneCharacter,
    unavailable as getRequestHeaders, unavailable as getThumbnailUrl, unavailable as printCharacters,
    unavailable as printMessages, unavailable as selectCharacterById, unavailable as favsToHotswap,
    unavailable as getFirstMessage, unavailable as delay, unavailable as default_user_avatar,
    unavailable as saveMetadata, unavailable as setUserName, unavailable as getUserAvatar,
    unavailable as getUserAvatars, unavailable as setUserAvatar, unavailable as writeExtensionField,
    unavailable as saveSettings, unavailable as getRegexedString, unavailable as macros,
    unavailable as settingsToUpdate, unavailable as promptManager, unavailable as setCurrentCharLorebooks,
    unavailable as setChatLorebook, unavailable as getOrCreateChatLorebook,
    unavailable as makeRawBindingEntry, unavailable as readBinding,
    substituteParamsExtended as substituteParams };
