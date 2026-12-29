// Parse only the script supplied by the caller. Pipe values, message text and
// macro results are never passed back to this reader as executable commands.
export function parseScript(source, known, baseDepth = 0) {
    if (typeof source !== 'string' || source.length > 16000) throw Error('命令过长或格式不正确');
    let cursor = 0, count = 0;
    const at = token => source.startsWith(token, cursor);
    const skip = () => { while (/\s/.test(source[cursor] || '')) cursor++; };
    const fail = message => { throw Error(`${message} (${cursor + 1})`); };
    const end = () => cursor >= source.length || at('|') || at(':}');
    function value(depth) {
        if (at('{:')) {
            cursor += 2;
            const start = cursor;
            const body = pipeline(depth + 1);
            body.source = source.slice(start, cursor - 2);
            const immediate = at('()');
            if (immediate) cursor += 2;
            return { body, immediate };
        }
        const quoted = at('"') || at("'") ? source[cursor++] : '';
        let text = '';
        while (cursor < source.length) {
            if (quoted && at(quoted)) {
                cursor++;
                return { text, quoted: true };
            }
            if (!quoted && (end() || /\s/.test(source[cursor]))) break;
            if (at('\\') && /[|\\'"{}:]/.test(source[cursor + 1] || '')) {
                text += source[cursor + 1];
                cursor += 2;
            } else if (at('{{')) {
                const close = source.indexOf('}}', cursor + 2);
                if (close < 0) fail('宏未闭合');
                text += source.slice(cursor, close + 2);
                cursor = close + 2;
            } else text += source[cursor++];
        }
        if (quoted) fail('引号未闭合');
        return { text };
    }
    function pipeline(depth) {
        if (baseDepth + depth > 16) fail('闭包嵌套过深');
        const commands = [], defaults = [];
        skip();
        while (cursor < source.length && !at(':}')) {
            if (at('|')) { cursor++; skip(); continue; }
            if (at('//') || at('/#')) {
                while (!end()) cursor++;
                continue;
            }
            if (!at('/')) {
                const param = depth && !commands.length && /^([\w.-]+)=/.exec(source.slice(cursor));
                if (!param) fail('需要以 / 开头的命令');
                cursor += param[0].length;
                defaults.push([param[1], value(depth)]);
                skip();
                continue;
            }
            cursor++;
            const shorthand = at(':');
            if (shorthand) cursor++;
            const name = shorthand ? 'run' : /^[\w-]+/.exec(source.slice(cursor))?.[0]?.toLowerCase();
            if (!name || !known(name)) fail(`不支持的命令 /${name || ''}`);
            if (!shorthand) cursor += name.length;
            if (++count > 128) fail('命令过多');
            if (!shorthand && !end() && !/\s/.test(source[cursor])) fail('命令名无效');
            skip();
            const named = [], args = [];
            let separator = '';
            while (!end()) {
                const key = (!args.length || shorthand) && /^([\w.-]+)=/.exec(source.slice(cursor));
                if (key) cursor += key[0].length;
                let item = value(depth);
                if (item.quoted && item.text.trimStart().startsWith('/') && ['if', 'while', 'times'].includes(name)
                    && (!key || key[1] === 'else')) {
                    const body = parseScript(item.text, known, baseDepth + depth + 1);
                    count += body.count;
                    if (count > 128) fail('命令过多');
                    item = { body };
                }
                if (key) named.push([key[1], item]);
                else args.push({ ...item, separator: args.length ? separator : '' });
                const start = cursor;
                skip();
                separator = source.slice(start, cursor);
            }
            commands.push({ name, named, args });
        }
        if (depth) {
            if (!at(':}')) fail('闭包未闭合');
            cursor += 2;
        } else if (cursor !== source.length) fail('多余的闭包结束符');
        return { commands, defaults };
    }
    const result = pipeline(0);
    if (!count) fail('命令为空');
    return { ...result, count, source };
}

export function checkKey(name) {
    if (typeof name !== 'string' || !name || name.length > 128 || ['constructor', 'prototype', '__proto__'].includes(name)) {
        throw Error('无效的变量名');
    }
    return name;
}

export class SlashCommandScope {
    constructor(parent = null) {
        this.parent = parent;
        this.variables = new Map();
        this.pipe = parent?.pipe ?? '';
    }
    owner(name) {
        return this.variables.has(checkKey(name)) ? this : this.parent?.owner(name);
    }
    existsVariable(name) { return !!this.owner(name); }
    getVariable(name) { return this.owner(name)?.variables.get(name); }
    letVariable(name, value) { this.variables.set(checkKey(name), value); }
    setVariable(name, value) { (this.owner(name) || this).letVariable(name, value); }
}

// Constructor shapes used by helper extensions to register local commands.
export class SlashCommand {
    static fromProps(props) { return Object.assign(new this(), props); }
}
export class SlashCommandArgument extends SlashCommand {
    constructor(description, typeList, isRequired, acceptsMultiple, defaultValue, enumList) {
        super();
        Object.assign(this, { description, typeList, isRequired, acceptsMultiple, defaultValue, enumList });
    }
}
export class SlashCommandNamedArgument extends SlashCommandArgument {
    constructor(name, ...rest) { super(...rest); this.name = name; }
}
export class SlashCommandEnumValue {
    constructor(value, description, type, icon) { Object.assign(this, { value, description, type, icon }); }
}
export const ARGUMENT_TYPE = Object.fromEntries(['string', 'number', 'boolean', 'list', 'dictionary', 'closure',
    'variable', 'subcommand', 'range'].map(type => [type.toUpperCase(), type]));
export const commonEnumProviders = { boolean: () => () => ['true', 'false'].map(v => new SlashCommandEnumValue(v)) };
export const enumTypes = { enum: 'enum' }, enumIcons = { file: 'file' };
export class SlashCommandAbortController extends AbortController {}
