// SillyTavern stores visible to the pinned helper modules. One instance per iframe.
export const uuidv4 = () => crypto.randomUUID();
export const world_names = ['card'];
export const selected_world_info = [];
export const getWorldInfoSettings = () => ({ world_info: { globalSelect: [...(library?.global || [])] } });
export const getChatLorebook = () => library?.chat ?? null;
export const getCurrentChatId = () => 'current';
export const MAX_UID = 1000000, BINDING_UID = MAX_UID + 1;
export const reloadEditor = () => {};
export { reloadEditor as reloadEditorDebounced };
export const parseRegexFromString = text => {
    const match = text.match(/^\/(.+)\/([dgimsuvy]*)$/s);
    if (match) {
        try { return new RegExp(match[1], match[2]); } catch { /* literal keyword */ }
    }
};
// Worldbook script bindings are not an alternate route to script authorization.
export const isBindingEntry = entry => entry?.uid === BINDING_UID || !!entry?.extra?.tavern_helper;
export function mergeBindings(entries) {
    if (entries.length) throw Error('不支持世界书脚本绑定');
}
export const normalizeBinding = data => mergeBindings(Object.values(data.entries).filter(isBindingEntry));

export const characters = [];
export const this_chid = '0';
export const unshallowCharacter = async () => {};
export const RawCharacter = {
    findIndex(name = 'current') {
        return ['current', characters[0]?.name, 'current.png'].includes(name) ? 0 : -1;
    },
    find({ name }) { return characters[this.findIndex(name)]; }
};
export function getCharLorebooks({ name } = {}) {
    if (RawCharacter.findIndex(name) < 0) throw Error('仅允许读取当前角色');
    return library ? { primary: library.primary, additional: [...library.additional] } : { primary: 'card', additional: [] };
}
export const user_avatar = 'user.png';
export const persona_description_positions = { IN_PROMPT: 0 };
export const power_user = { default_persona: user_avatar };
export const regex_placement = { USER_INPUT: 1, AI_OUTPUT: 2, SLASH_COMMAND: 3, WORLD_INFO: 5, REASONING: 6 };
export const preset_manager = { getAllPresets: () => ['RP-Hub'], getSelectedPresetName: () => 'RP-Hub' };
export const oai_settings = {};
export const getCompletionPresetByName = name => name === 'RP-Hub' ? oai_settings : undefined;

let book = [], version = 0, post, writing, slash, editing, revision;
let library, creating;
// A pending updater belongs to both its original snapshot and its original chat floor.
const currentEdit = () => editing?.version === version && editing.revision === revision();
export const guardedEdit = fn => async (...args) => {
    if (editing !== undefined) throw Error('当前面板已有世界书修改进行中');
    editing = { version, revision: revision() };
    try {
        const result = await fn(...args);
        if (creating !== undefined) await saveWorldInfo(creating, { entries: {} });
        return result;
    } finally { editing = creating = undefined; }
};
export function setupSurface(send, execute, getRevision) {
    post = send;
    slash = execute;
    revision = getRevision;
}
export const executeSlashCommandsWithOptions = command => slash(command);
export function syncWorldbook(entries, nextVersion, response, collection = response?.library) {
    if (nextVersion >= version) {
        book = entries;
        version = nextVersion;
        library = collection;
        world_names.splice(0, world_names.length, 'card', ...(library?.books.map(item => item.name) || []));
        selected_world_info.splice(0, selected_world_info.length, ...(library?.global || []));
    }
    if (writing && response?.id === writing.id) {
        if (response.ok) writing.resolve();
        else writing.reject(Error('会话世界书更新未被接受'));
        writing = null;
    }
}
export async function loadWorldInfo(name) {
    const rows = name === 'card' ? book : library?.books.find(item => item.name === name)?.entries;
    if (!rows) throw Error('未绑定的世界书');
    return { entries: Object.fromEntries(rows.map(entry => [entry.uid, klona(entry)])) };
}
// A new book and its initial rows must be accepted in the same host write.
export function createNewWorldInfo(name) {
    if (!library || !currentEdit() || typeof name !== 'string' || !name.trim() || world_names.includes(name)) return false;
    creating = name;
    return true;
}
export async function deleteWorldInfo(name) {
    if (!library || !library.books.some(item => item.name === name)) return false;
    await commit(book, {
        books: library.books.filter(item => item.name !== name),
        primary: library.primary === name ? 'card' : library.primary,
        additional: library.additional.filter(item => item !== name),
        global: library.global.filter(item => item !== name),
        chat: library.chat === name ? null : library.chat
    });
    return true;
}
export function bindBooks(binding) {
    if (!library) throw Error('需开启增强兼容');
    return commit(book, { ...library, ...binding });
}
export async function saveWorldInfo(name, { entries }) {
    const rows = Object.values(entries);
    if (name === 'card') return commit(rows, library);
    if (!library || (creating !== name && !world_names.includes(name))) throw Error('未绑定的世界书');
    const books = library.books.map(item => item.name === name ? { name, entries: rows } : item);
    if (creating === name) books.push({ name, entries: rows });
    creating = undefined;
    return commit(book, { ...library, books });
}
function commit(rows, collection) {
    if (writing || !post || !currentEdit()) throw Error('世界书不可写或已更新，请重新读取');
    const id = uuidv4(), json = JSON.stringify(rows);
    const request = { type: 'writeBook', id, json, base: version, collection: collection && JSON.stringify(collection) };
    return new Promise((resolve, reject) => {
        // The host owns the deadline. A local timeout cannot undo an IndexedDB commit.
        writing = { id, resolve, reject };
        try { post(request); }
        catch (error) {
            writing = null;
            reject(error);
        }
    });
}

export const extension_prompts = Object.create(null);
export function setExtensionPrompt(id, value, position = 1, depth = 0, scan = false, role = 0, filter = null) {
    if (typeof id !== 'string' || !id || id.length > 128 || typeof value !== 'string'
        || value.length > 32000 || ![-1, 1].includes(position) || ![0, 1, 2].includes(role)
        || !Number.isInteger(depth) || depth < 0 || depth > 10000 || (filter && typeof filter !== 'function')) {
        throw Error('无效的注入提示词');
    }
    if (!value) delete extension_prompts[id];
    else {
        if (!Object.hasOwn(extension_prompts, id) && Object.keys(extension_prompts).length >= 32) {
            throw Error('注入提示词过多');
        }
        extension_prompts[id] = { value, position, depth, scan: !!scan, role, filter };
    }
}
