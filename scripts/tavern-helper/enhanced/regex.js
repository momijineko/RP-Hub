// Restrict formatting to the character rules projected into this sandbox.
export function applyRegex(text, rules, placement, options = {}, substitute = value => value) {
    if (typeof text !== 'string' || !text) return text;
    const { depth, isMarkdown, isPrompt, isEdit, characterOverride } = options;
    const expand = value => substitute(value, undefined, characterOverride);
    for (const rule of rules || []) {
        if (rule.disabled || !rule.findRegex || !rule.placement?.includes(placement)) continue;
        if (isEdit && !rule.runOnEdit) continue;
        if ((rule.markdownOnly || rule.promptOnly)
            ? !(isMarkdown && rule.markdownOnly || isPrompt && rule.promptOnly) : isMarkdown || isPrompt) continue;
        if (depth != null && ((rule.minDepth >= 0 && depth < rule.minDepth)
            || (rule.maxDepth != null && rule.maxDepth >= 0 && depth > rule.maxDepth))) continue;
        const parsed = /^\/(.*)\/([dgimsuvy]*)$/s.exec(rule.findRegex);
        let pattern;
        try { pattern = new RegExp(parsed ? parsed[1] : rule.findRegex, parsed?.[2] || ''); }
        catch { continue; }
        const replacement = String(rule.replaceString ?? '');
        text = text.replace(pattern, (...match) => {
            const named = typeof match.at(-1) === 'object' ? match.pop() : {};
            match.splice(-2);
            return expand(replacement.replace(/\{\{match\}\}|\$(\$|&|\d{1,2}|<[^>]+>)/gi, (_, key) => {
                if (key === '$') return '$';
                let capture = key?.startsWith('<') ? named[key.slice(1, -1)] : match[!key || key === '&' ? 0 : +key];
                for (const trim of rule.trimStrings || []) capture = capture?.replaceAll(expand(trim), '');
                return capture ?? '';
            }));
        });
    }
    return text;
}
