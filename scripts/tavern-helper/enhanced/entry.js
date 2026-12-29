import { parse } from 'es-module-lexer/js';
import * as host from './host.js';
import * as editor from './json-editor.js';

// These are the reviewed imports of the original extension, not fetchable paths.
const paths = new Set([
    'utils', 'i18n', 'world-info', 'extensions/regex/engine', 'preset-manager', 'extensions', 'openai',
    'power-user', 'macros', 'RossAscends-mods', 'user', 'authors-note', 'PromptManager', 'reasoning',
    'sse-stream', 'personas', 'slash-commands', 'popup', 'tokenizers', 'group-chats', 'templates',
    'macros/engine/MacroRegistry', 'slash-commands/SlashCommand', 'slash-commands/SlashCommandArgument',
    'slash-commands/SlashCommandCommonEnumsProvider', 'slash-commands/SlashCommandEnumValue',
    'slash-commands/SlashCommandParser'
].map(name => `../../../../../scripts/${name}.js`));
paths.add('../../../../../script.js');

const moduleUrl = source => URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
function binding(namespace) {
    const key = crypto.randomUUID();
    window[key] = namespace;
    // Export names originate only from the local bundle. Native ESM linking rejects missing exports.
    const names = Object.keys(namespace).join(',');
    return moduleUrl(`export const {${names}} = window["${key}"]; delete window["${key}"];`);
}

export async function loadEntry(entry) {
    const [imports, exports] = parse(entry);
    if (!exports.some(item => item.n === 'activateTauriTavernChatSurface')) throw Error('Missing helper hook');
    const modules = new Map();
    let offset = 0, code = '';
    for (const { s, e, d, n } of imports) {
        if (d === -2) continue; // import.meta
        // The dist build uses plain template literals for lazy imports.
        const path = n ?? /^`([./\w-]+)`$/.exec(entry.slice(s, e))?.[1];
        const namespace = paths.has(path) ? host : path === '../lib/jsoneditor.js' ? editor : null;
        if (!namespace || s < offset) throw Error('Unsupported helper import');
        if (!modules.has(namespace)) modules.set(namespace, binding(namespace));
        const url = modules.get(namespace);
        code += entry.slice(offset, s) + (d === -1 ? url : JSON.stringify(url));
        offset = e;
    }
    code += entry.slice(offset);
    // The helper minifies this function's name differently on each build. Vue is already local.
    const loader = /[a-zA-Z_$][\w$]*\(`https:\/\/testingcf\.jsdelivr\.net\/npm\/vue\/dist\/vue\.runtime\.global\.prod\.min\.js`\);/g;
    if (code.match(loader)?.length !== 1) throw Error('Unrecognized helper Vue loader');
    const url = moduleUrl(code.replace(loader, ''));
    try { return await import(url); }
    finally { URL.revokeObjectURL(url); }
}
