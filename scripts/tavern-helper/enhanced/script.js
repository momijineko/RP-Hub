import { builtins, stringify } from './commands.js';
import { checkKey, parseScript, SlashCommand, SlashCommandScope, SlashCommandAbortController } from './pipeline.js';

const commands = builtins();
let host;
export function configureScript(context) {
    host = { ...context, isClosure: value => value instanceof SlashCommandClosure };
}

const result = pipe => ({ pipe, isError: false, isAborted: false });
const has = name => commands.has(name) || Object.hasOwn(SlashCommandParser.commands, name);
// Some extensions call commands directly. Treat those inputs as literal values
// and share the same execution limits as a parsed pipeline.
function builtinDescriptor(name) {
    return SlashCommand.fromProps({
        name, aliases: [], namedArgumentList: [], unnamedArgumentList: [],
        async callback({ _scope, _abortController, ...params } = {}, value) {
            const named = Object.entries(params).map(([key, literal]) => [key, { literal }]);
            const values = value == null ? [] : Array.isArray(value) ? value : [value];
            const args = values.map(literal => ({ literal, separator: ' ' }));
            const closure = new SlashCommandClosure({ defaults: [], commands: [{ name, args, named }] }, _scope);
            closure.abortController = _abortController;
            return (await closure.execute()).pipe;
        }
    });
}
export class SlashCommandParser {
    static commands = Object.create(null);
    static {
        for (const name of commands.keys()) this.commands[name] = builtinDescriptor(name);
    }
    static addCommandObject(command) {
        if (typeof command.callback !== 'function') throw Error('命令缺少回调');
        for (const name of [command.name, ...(command.aliases || [])]) {
            const key = checkKey(name).toLowerCase();
            if (commands.has(key)) throw Error(`不能替换内置命令 /${key}`);
            this.commands[key] = command;
        }
    }
    parse(source, _strict, _flags, abortController) {
        const block = new SlashCommandClosure(parseScript(source, has));
        block.abortController = abortController;
        return block;
    }
}

// One budget and one captured floor per pipeline, including nested closures.
function execution(controller = new SlashCommandAbortController()) {
    const signal = controller.signal;
    const revision = host.revision();
    const deadline = performance.now() + 3000;
    let steps = 0;
    return {
        controller, breaking: false, serialized: new Map(),
        check() {
            if (signal?.aborted) throw Error('命令已中止');
            if (performance.now() >= deadline) throw Error('命令超时');
            if (host.revision() !== revision) throw Error('会话楼层已更新');
        },
        step() {
            this.check();
            if (++steps > 2048) throw Error('命令执行次数超出限制');
        }
    };
}

function expand(text, scope) {
    return text.replace(/\{\{([^{}]+)\}\}/g, (raw, token) => {
        const [kind, key, index] = token.split('::');
        switch (kind.toLowerCase()) {
            case 'pipe': return scope.pipe;
            case 'timesindex': return scope.getVariable('timesIndex') ?? '';
            case 'var': {
                let value = scope.getVariable(checkKey(key));
                if (index != null) {
                    if (typeof value === 'string') value = JSON.parse(value);
                    value = value && Object.hasOwn(value, checkKey(index)) ? value[index] : '';
                }
                if (host.isClosure(value)) throw Error('请用 /run 调用闭包');
                return stringify(value);
            }
            case 'getvar': case 'getglobalvar': {
                const store = host.variables(kind.toLowerCase() === 'getvar' ? 'chat' : 'global');
                if (key && Object.hasOwn(store, checkKey(key))) return stringify(store[key]);
                const value = host.substitute(raw);
                return value === raw ? '' : value;
            }
            default: return host.substitute(raw);
        }
    });
}

function invokeExtension(command, ctx) {
    const props = Object.assign(Object.create(null), ctx.named);
    for (const arg of command.namedArgumentList || []) {
        if (arg.isRequired && props[arg.name] == null) throw Error(`缺少参数 ${arg.name}`);
        if (props[arg.name] == null && arg.defaultValue !== undefined) props[arg.name] = arg.defaultValue;
        if (arg.acceptsMultiple && props[arg.name] != null && !Array.isArray(props[arg.name])) {
            props[arg.name] = [props[arg.name]];
        }
    }
    const arg = command.unnamedArgumentList?.[0];
    if (arg?.isRequired && !ctx.args.length && !ctx.pipe) throw Error('缺少命令参数');
    Object.assign(props, { _scope: ctx.scope, _abortController: ctx.state.controller, _parserFlags: {} });
    return command.callback(props, arg?.acceptsMultiple ? ctx.args : ctx.args.length === 1 ? ctx.args[0] : ctx.value);
}

export class SlashCommandClosure {
    constructor(program, parent = null) {
        this.program = program;
        this.scope = new SlashCommandScope(parent);
        this.commandCount = program.count ?? program.commands.length;
    }
    async execute() {
        const state = execution(this.abortController);
        const signal = state.controller.signal;
        let timer, cancel;
        try {
            state.check();
            const cancelled = new Promise((_, reject) => {
                cancel = () => reject(Error('命令已中止'));
                signal?.addEventListener('abort', cancel, { once: true });
                timer = setTimeout(() => {
                    reject(Error('命令超时'));
                    state.controller.abort('命令超时');
                }, 3000);
            });
            return result(await Promise.race([this.evaluate(state, {}, this.scope.pipe, 0), cancelled]));
        } finally {
            clearTimeout(timer);
            if (cancel) signal?.removeEventListener('abort', cancel);
        }
    }
    async evaluate(state, bindings, pipe, depth) {
        if (depth > 16) throw Error('闭包调用过深');
        const scope = depth ? new SlashCommandScope(this.scope.parent) : this.scope;
        scope.pipe = pipe;
        const read = item => {
            if (Object.hasOwn(item, 'literal')) return item.literal;
            return item.body ? new SlashCommandClosure(item.body, scope) : expand(item.text, scope);
        };
        for (const [key, item] of this.program.defaults) scope.letVariable(key, read(item));
        for (const [key, value] of Object.entries(bindings)) scope.letVariable(key, value);
        const run = (closure, args, input) => {
            state.check();
            if (!host.isClosure(closure)) throw Error('需要闭包');
            return closure.evaluate(state, args, input, depth + 1);
        };
        let index = 0;
        for (const command of this.program.commands) {
            state.step();
            const { name } = command;
            const refreshNamed = () => {
                const values = Object.create(null);
                for (const [key, item] of command.named) {
                    checkKey(key);
                    const value = read(item);
                    values[key] = Object.hasOwn(values, key) ? [values[key], value].flat() : value;
                }
                return values;
            };
            const named = refreshNamed();
            for (const [key, item] of command.named) {
                if (item.immediate) named[key] = await run(named[key], {}, scope.pipe);
            }
            const args = [];
            let size = 0;
            for (const item of command.args) {
                const arg = read(item);
                const value = item.immediate ? await run(arg, {}, scope.pipe) : arg;
                if (typeof value === 'string') size += value.length;
                if (size > 4000000) throw Error('命令参数过长');
                args.push(value);
            }
            state.check();
            const join = (from = 0) => args.slice(from).map((arg, i) =>
                (i ? command.args[from + i].separator : '') + arg).join('');
            const ctx = { host, name, state, scope, named, args, pipe: scope.pipe, run, refreshNamed, join,
                value: args.length ? join() : scope.pipe };
            const next = commands.has(name) ? await commands.get(name)(ctx)
                : await invokeExtension(SlashCommandParser.commands[name], ctx);
            state.check();
            scope.pipe = stringify(next);
            this.onProgress?.(++index, this.program.commands.length);
            if (state.breaking) break;
        }
        return scope.pipe;
    }
}

export async function executeSlashCommandsWithOptions(text, options = {}) {
    const closure = new SlashCommandParser().parse(text, true, options.parserFlags, options.abortController);
    closure.scope.parent = options.scope ?? null;
    closure.onProgress = options.onProgress;
    return closure.execute();
}
