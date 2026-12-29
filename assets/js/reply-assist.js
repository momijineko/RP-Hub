window.useReplyAssist = function ({ requestSuggestions, busy, scope, save, history }) {
    // Only the options are saved. In-flight requests and errors belong to this view.
    const pending = Vue.shallowReactive(new Map());
    const errors = Vue.reactive(new WeakMap());
    const hasOptions = message => Array.isArray(message?.replySuggestions)
        && message.replySuggestions.length === 3 && message.replySuggestions.every(text => typeof text === 'string');

    function cancelAll() {
        for (const controller of pending.values()) controller.abort();
        pending.clear();
    }
    Vue.watch(scope, cancelAll, { flush: 'sync' });
    Vue.onBeforeUnmount(cancelAll);

    async function generate(message) {
        const index = history.value.indexOf(message);
        if (index < 0 || busy.value || pending.has(message) || message.role !== 'assistant') return;
        const controller = new AbortController();
        const content = message.content;
        pending.set(message, controller);
        errors.delete(message);
        const current = () => pending.get(message) === controller
            && history.value[index] === message && content === message.content;
        try {
            const suggestions = await requestSuggestions(index, controller.signal);
            if (!current()) return;
            if (!Array.isArray(suggestions) || suggestions.length !== 3
                || !suggestions.every(text => typeof text === 'string' && text.trim() && text.trim().length <= 100)) {
                throw new SyntaxError();
            }
            const choices = suggestions.map(text => text.trim());
            if (new Set(choices).size !== 3) throw new SyntaxError();
            message.replySuggestions = choices;
            save();
        } catch (error) {
            if (current()) errors.set(message, error instanceof SyntaxError
                ? '选项格式不正确，请重试。' : error.message || '生成失败，请重试。');
        } finally {
            if (pending.get(message) === controller) pending.delete(message);
        }
    }
    return { generate, hasOptions, cancelAll, isLoading: message => pending.has(message), error: message => errors.get(message) };
};
