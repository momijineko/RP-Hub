import { checkKey } from './pipeline.js';

export function stringify(value) {
    const text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    if (text.length > 4000000) throw Error('命令输出过长');
    return text;
}
const own = (obj, key) => obj && Object.hasOwn(obj, key) ? obj[key] : undefined;
const isOff = value => /^(?:false|off|no|0|)$/i.test(value);
const numeric = value => String(value).trim() !== '' && Number.isFinite(Number(value));
const number = value => {
    if (!numeric(value)) throw Error('需要有限数值');
    return Number(value);
};
const flag = (value, fallback = false) => value == null ? fallback : !isOff(value);

function typed(value, type) {
    switch (type) {
        case 'number': return number(value);
        case 'boolean': return flag(value);
        case 'string': return stringify(value);
        case 'list':
        case 'array':
        case 'dictionary':
        case 'object': {
            const obj = JSON.parse(value);
            if (!obj || typeof obj !== 'object' || Array.isArray(obj) !== ['array', 'list'].includes(type)) {
                throw Error('变量类型与内容不符');
            }
            return obj;
        }
        case 'null': return null;
        default: return value;
    }
}

function container(value, index) {
    checkKey(index);
    if (value == null || value === '') return /^\d+$/.test(index) ? [] : {};
    const obj = typeof value === 'string' ? JSON.parse(value) : value;
    if (!obj || typeof obj !== 'object') throw Error('变量不支持索引');
    return Array.isArray(obj) ? obj.slice() : { ...obj };
}

function variable({ name, named, args, pipe, host, scope, join }) {
    const local = name === 'var' || name === 'let';
    const target = name.includes('global') ? 'global' : 'chat';
    const store = local ? null : host.variables(target);
    const operation = name.replace(/(?:global|chat)?var$/, '');
    const key = checkKey(named.key ?? args[0] ?? pipe);
    const saved = local ? scope.getVariable(key) : own(store, key);
    const { index } = named;
    const obj = index === undefined ? null : container(saved, index);
    if (Array.isArray(obj) && (!/^(?:0|[1-9]\d*)$/.test(index) || Number(index) > 65535)) throw Error('数组索引无效');
    const old = obj ? own(obj, index) : saved;
    const from = named.key == null ? 1 : 0;
    if (operation === 'get' || (name === 'var' && args.length <= from && named.key == null)) return old;
    if (operation === 'flush' && !obj) {
        delete store[key];
        host.save();
        return '';
    }
    const input = args.length === from + 1 ? args[from] : args.length > from ? join(from) : pipe;
    let result;
    let list;
    if (operation === 'flush') {
        if (Array.isArray(obj)) obj.splice(Number(index), 1);
        else delete obj[index];
    } else {
        if (operation === 'inc' || operation === 'dec') result = number(old || 0) + (operation === 'inc' ? 1 : -1);
        else if (operation === 'add') {
            if (typeof old === 'string' && old.startsWith('[')) {
                try { list = JSON.parse(old); } catch { /* append to plain text */ }
            }
            if (Array.isArray(list)) result = stringify([...list, input]);
            else if (Array.isArray(old)) result = [...old, input];
            else if (numeric(old || 0) && numeric(input)) result = number(old || 0) + number(input);
            else result = stringify(old) + stringify(input);
        } else result = typed(input, named.as ?? named.type);
        if (host.isClosure(result) && (!local || obj)) throw Error('闭包只能保存在局部变量');
        if (typeof result === 'number') number(result);
        if (obj) obj[index] = result;
    }
    const next = obj ? (saved == null || typeof saved === 'string' ? stringify(obj) : obj) : result;
    if (local) {
        if (name === 'let') scope.letVariable(key, next);
        else scope.setVariable(key, next);
    } else {
        stringify(next);
        store[key] = next;
        host.save();
    }
    return host.isClosure(result) ? '' : Array.isArray(list) ? [...list, input].join(',') : result;
}

function resolve(value, { host, scope }) {
    if (typeof value !== 'string' || !value || numeric(value)) return value;
    return scope.getVariable(value) ?? own(host.variables('chat'), value) ?? own(host.variables('global'), value) ?? value;
}

function condition(ctx) {
    const { left, right, rule = 'eq' } = ctx.named;
    if (left == null) throw Error('缺少条件 left');
    let a = resolve(left, ctx), b = resolve(right, ctx);
    if (numeric(a) && numeric(b)) { a = Number(a); b = Number(b); }
    else { a = stringify(a).toLowerCase(); b = stringify(b).toLowerCase(); }
    switch (rule.toLowerCase()) {
        case 'eq': return a === b;
        case 'neq': case 'ne': return a !== b;
        case 'lt': return a < b;
        case 'lte': return a <= b;
        case 'gt': return a > b;
        case 'gte': return a >= b;
        case 'in': return String(b).includes(a);
        case 'nin': return !String(b).includes(a);
        case 'not': return !flag(a);
        case 'truthy': return flag(a);
        default: throw Error(`未知条件 ${rule}`);
    }
}

const math = {
    add: (...xs) => xs.reduce((a, b) => a + b),
    sub: (...xs) => xs.reduce((a, b) => a - b),
    mul: (...xs) => xs.reduce((a, b) => a * b),
    div: (a, b) => b ? a / b : 0, mod: (a, b) => b ? a % b : 0, pow: (a, b) => a ** b,
    min: (...xs) => Math.min(...xs), max: (...xs) => Math.max(...xs), abs: Math.abs, sqrt: Math.sqrt, round: Math.round, floor: Math.floor,
    ceil: Math.ceil, sin: Math.sin, cos: Math.cos, tan: Math.tan, log: Math.log,
    len: input => {
        try { const obj = JSON.parse(input); if (obj && typeof obj === 'object') return Object.keys(obj).length; }
        catch { /* A plain string has a length too. */ }
        return stringify(input).length;
    }
};
function arithmetic(ctx) {
    if (['len', 'length'].includes(ctx.name)) return math.len(resolve(ctx.value, ctx));
    const values = (ctx.args.length ? ctx.args : [ctx.pipe]).map(item => resolve(item, ctx));
    const op = math[ctx.name];
    if (op.length && op.length !== values.length) throw Error(`/${ctx.name} 的参数数量不正确`);
    return number(op(...values.map(number)));
}

function messages({ named, value, host }) {
    const chat = host.chat;
    if (!chat.length || !value) return '';
    const range = /^(-?\d+)(?:-(-?\d+)?)?$/.exec(value);
    if (!range) throw Error('消息范围无效');
    const offset = n => Number(n) < 0 ? chat.length + Number(n) : Number(n);
    const start = offset(range[1]), last = range[2] ? offset(range[2]) : value && !value.endsWith('-') ? start : chat.length - 1;
    const rows = [];
    for (let i = Math.max(0, start); i <= Math.min(last, chat.length - 1); i++) {
        const msg = chat[i];
        const role = msg.is_system ? 'system' : msg.is_user ? 'user' : 'assistant';
        if (named.role && named.role !== 'all' && role !== named.role) continue;
        if (named.hidden && named.hidden !== 'all' && flag(named.hidden) !== !!msg.is_system) continue;
        const author = msg.name || (msg.is_user ? host.user() : host.character());
        rows.push((flag(named.names, true) ? `${author}: ` : '') + msg.mes);
    }
    return rows.join('\n\n');
}

function random({ named }) {
    const from = number(named.from ?? 0), to = number(named.to ?? 1);
    const value = from + (to - from) * Math.random();
    if (!named.round) return value;
    return (named.round === 'floor' ? Math.floor : named.round === 'ceil' ? Math.ceil : Math.round)(value);
}

function sorted(ctx) {
    const value = resolve(ctx.value, ctx);
    const list = typeof value === 'string' ? JSON.parse(value) : value;
    if (!Array.isArray(list)) throw Error('需要数组');
    return list.slice().sort((a, b) => stringify(a).localeCompare(stringify(b), 'en', { numeric: true }));
}

function listing({ named, host }) {
    const keys = named.scope === 'global' ? ['global'] : named.scope === 'local' || named.scope === 'chat'
        ? ['chat'] : ['chat', 'global'];
    return keys.map(type => {
        const entries = Object.entries(host.variables(type));
        const title = type === 'global' ? 'Global variables' : 'Local variables (current)';
        const list = entries.map(([key, value]) => `${key}: ${stringify(value)}`).join('\n\n');
        return `### ${title}:\n${list || `No ${type === 'chat' ? 'local' : 'global'} variables`}`;
    }).join('\n\n');
}

async function control(ctx) {
    const { name, named, args, run, pipe, scope, host } = ctx;
    const body = args.at(-1);
    if (name === 'run') {
        const block = host.isClosure(body) ? body : body ? scope.getVariable(checkKey(body)) : ctx.state.serialized.get(pipe);
        return run(block, named, pipe);
    }
    if (name === 'if') {
        const selected = condition(ctx) ? body : named.else;
        return selected == null ? '' : run(selected, {}, pipe);
    }
    const times = name === 'times' ? Math.trunc(number(resolve(args[0], ctx))) : Infinity;
    if (name === 'times' && (times < 0 || times > 1000)) throw Error('循环次数超出限制');
    let output = pipe;
    for (let i = 0; i < times; i++) {
        if (name === 'while' && !condition({ ...ctx, named: ctx.refreshNamed() })) break;
        if (i >= 1000) throw Error('循环次数超出限制');
        output = await run(body, { timesIndex: String(i) }, output);
        if (ctx.state.breaking) { ctx.state.breaking = false; break; }
    }
    return output;
}

export function builtins() {
    const commands = new Map();
    for (const global of ['', 'chat', 'global']) {
        for (const op of ['get', 'set', 'add', 'inc', 'dec', 'flush']) commands.set(`${op}${global}var`, variable);
    }
    for (const name of ['let', 'var']) commands.set(name, variable);
    for (const name of Object.keys(math)) commands.set(name, arithmetic);
    commands.set('length', arithmetic);
    commands.set('rand', random);
    commands.set('sort', sorted);
    commands.set('listvar', listing);
    commands.set('listchatvar', listing);
    for (const name of ['if', 'times', 'while', 'run']) commands.set(name, control);
    for (const name of ['setinput', 'send']) commands.set(name, ({ host, value }) => {
        host.draft(value);
        return value;
    });
    commands.set('messages', messages);
    commands.set('closure-serialize', ({ args, state, host }) => {
        const [closure] = args;
        if (!host.isClosure(closure)) throw Error('需要闭包');
        state.serialized.set(closure.program.source, closure);
        return closure.program.source;
    });
    commands.set('closure-deserialize', ({ value, state }) => {
        if (!state.serialized.has(value)) throw Error('仅可恢复本次运行已序列化的闭包');
        return value;
    });
    commands.set('pass', ctx => ctx.value);
    commands.set('echo', ctx => ctx.value);
    commands.set('flushpipe', () => '');
    commands.set('break', ctx => { ctx.state.breaking = true; return ctx.value; });
    commands.set('abort', () => { throw Error('命令已中止'); });
    commands.set('delay', async ({ value, state }) => {
        await new Promise(resolve => setTimeout(resolve, Math.max(0, Math.min(number(value), 3000))));
        state.check();
        return '';
    });
    return commands;
}
