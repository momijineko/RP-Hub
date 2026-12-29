// Only interpret the small, data-only subset of EJS used in character worldbooks.
// Never compile a template or re-parse a variable value as template source.
(function () {
    function read(source, path) {
        for (const key of path.trim().replace(/\[(\d+)\]/g, '.$1').split('.')) {
            if (source == null || !Object.hasOwn(source, key) || ['__proto__', 'prototype', 'constructor'].includes(key)) return;
            source = source[key];
        }
        return source;
    }

    const format = value => value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
    function lookup(kind, path, { floor, state }) {
        const message = () => read(floor, path) ?? read(floor?.stat_data, path);
        switch (kind.toLowerCase()) {
            case 'getglobalvar': return read(state?.extension?.variables?.global, path);
            case 'getvar': return read(state?.chat, path) ?? message() ?? read(state?.character, path);
            default: return message();
        }
    }

    function expand(text, context, random = false) {
        return text.replace(/\{\{(format_message_variable|get_message_variable|message_variable|getvar|getglobalvar|random|)::([^{}]+)\}\}/gi,
            (raw, kind, path) => {
                if (!kind || kind.toLowerCase() === 'random') {
                    if (!random) return raw;
                    const choices = path.split('::');
                    return choices[Math.floor(Math.random() * choices.length)].trim();
                }
                const value = lookup(kind, path, context);
                return value === undefined ? raw : format(value);
            });
    }

    function evaluate(expression, context) {
        const match = expression.match(/^(getvar|getglobalvar|get_message_variable|message_variable)\(\s*(['"])([^'"\\]+)\2\s*\)\s*(?:(===?|!==?|<=?|>=?)\s*(-?\d+(?:\.\d+)?|true|false|null|'[^'\\]*'|"[^"\\]*"))?$/i);
        if (!match) throw Error('Unsupported expression');
        const [, kind, , path, op, literal] = match;
        const value = lookup(kind, path, context);
        if (!op) return value;
        const right = literal.startsWith("'") ? literal.slice(1, -1) : JSON.parse(literal);
        const left = Array.isArray(value) && value.length === 2 && typeof value[1] === 'string' ? value[0] : value;
        if (left !== null && typeof left === 'object') return false;
        switch (op) {
            case '<': return left < right;
            case '>': return left > right;
            case '<=': return left <= right;
            case '>=': return left >= right;
            case '==': return left == right;
            case '!=': return left != right;
            case '===': return left === right;
            case '!==': return left !== right;
        }
    }

    function render(text, context) {
        const stack = [];
        let show = true, result = '', offset = 0;
        const literal = part => {
            if (part.includes('<%')) throw Error('Unclosed tag');
            if (show) result += expand(part, context, true);
        };
        for (const tag of text.matchAll(/<%([_=-]?)([\s\S]*?)([_-]?)%>/g)) {
            const [, prefix, code, suffix] = tag;
            const part = text.slice(offset, tag.index);
            literal(prefix === '_' ? part.trimEnd() : part);
            offset = tag.index + tag[0].length;
            if (suffix === '_') {
                while (offset < text.length && /\s/.test(text[offset])) offset++;
            } else if (suffix === '-') offset += text.slice(offset, offset + 2).match(/^\r?\n/)?.[0].length || 0;
            const statement = code.trim();
            if (prefix === '=' || prefix === '-') {
                const value = evaluate(statement, context);
                if (show) result += format(value);
                continue;
            }
            const branch = statement.match(/^(\}\s*else\s+)?if\s*\((.+)\)\s*\{$/);
            if (branch && !branch[1]) {
                const matched = !!evaluate(branch[2].trim(), context);
                stack.push({ parent: show, matched });
                show = show && matched;
                continue;
            }
            const group = stack.at(-1);
            if (!group) throw Error('Unexpected directive');
            if (statement === '}') {
                show = stack.pop().parent;
            } else if (!group.closed && (branch || /^\}\s*else\s*\{$/.test(statement))) {
                const matched = !branch || !!evaluate(branch[2].trim(), context);
                show = group.parent && !group.matched && matched;
                group.matched ||= matched;
                group.closed = !branch;
            } else throw Error('Unsupported directive');
        }
        literal(text.slice(offset));
        if (stack.length) throw Error('Unclosed condition');
        return result;
    }

    window.RPHubTavernTemplates = { expand, render };
})();
