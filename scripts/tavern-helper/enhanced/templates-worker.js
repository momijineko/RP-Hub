// This worker receives no host bridge, raw model connection, or live chat object.
self.onmessage = ({ data: { jobs, floor, state, user, name } }) => {
    const read = (root, path) => {
        for (const part of String(path).replace(/\[(\d+)\]/g, '.$1').split('.')) {
            if (!root || !Object.hasOwn(root, part) || ['constructor', 'prototype', '__proto__'].includes(part)) return;
            root = root[part];
        }
        return root;
    };
    const message = path => read(floor, path) ?? read(floor?.stat_data, path);
    const locals = {
        user, char: name, get_message_variable: message, message_variable: message,
        getglobalvar: path => read(state?.extension?.variables?.global, path),
        getvar: path => read(state?.chat, path) ?? message(path) ?? read(state?.character, path)
    };
    const results = [];
    let size = 0;
    for (const [uid, text] of jobs) {
        try {
            const value = self.ejs.render(text, locals, { compileDebug: false });
            if (typeof value !== 'string' || value.length > 128000 || (size += value.length) > 512000) break;
            results.push([uid, value]);
        } catch { /* The host reports the individual entry and tries the data-only renderer. */ }
    }
    self.postMessage(results);
};
