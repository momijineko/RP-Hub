// Anko drafts live only in the composer. Only a confirmed roll becomes a chat turn.
window.useAnko = function ({ requestTable, submit, busy, scope, scopeHistory }) {
    const { reactive, computed, watch } = Vue;
    const ranges = ['1–4', '5–7', '8–9', '10'];
    const hitIndex = n => n <= 4 ? 0 : n <= 7 ? 1 : n <= 9 ? 2 : 3;
    const defaultQuestion = '接下来会发生什么？';
    const defaultOutcomes = ['顺势发展', '合理变化', '意外转折', '罕见转折'];
    const blank = () => ({ open: false, question: defaultQuestion, outcomes: [...defaultOutcomes],
        loading: false, rolling: false, roll: null, error: '' });
    const draft = reactive(blank());
    let controller, timer;
    const valid = (question, outcomes) => typeof question === 'string' && question.trim().length > 0
        && question.length <= 160 && Array.isArray(outcomes) && outcomes.length === 4
        && outcomes.every(s => typeof s === 'string' && s.trim() && s.length <= 100)
        && new Set(outcomes.map(s => s.trim())).size === 4;
    const isRecord = record => record?.version === 1 && Number.isInteger(record.roll)
        && record.roll >= 1 && record.roll <= 10 && valid(record.question, record.outcomes);
    const ready = computed(() => valid(draft.question, draft.outcomes));
    function reset() {
        controller?.abort();
        controller = null;
        clearTimeout(timer);
        Object.assign(draft, blank());
    }
    watch(scope, (next, prev) => {
        if (prev && next && next !== prev) reset();
    }, { flush: 'sync' });
    // A collapsed draft can still hold edits or a roll. The scope watcher resets it on generation.
    const hasDraft = computed(() => draft.open || draft.loading || draft.rolling || draft.roll !== null
        || draft.question !== defaultQuestion || draft.outcomes.some((text, i) => text !== defaultOutcomes[i]));
    watch(() => !busy.value && hasDraft.value ? scopeHistory() : null, (next, prev) => {
        if (prev && next && next !== prev) reset();
    }, { flush: 'sync' });
    function cancel() {
        controller?.abort();
        controller = null;
        draft.loading = false;
    }
    async function generate(free = false) {
        if (busy.value || draft.loading || draft.roll || draft.rolling) return;
        const question = free ? '' : draft.question.trim();
        const pending = new AbortController();
        controller = pending;
        draft.loading = true;
        draft.error = '';
        try {
            const text = await requestTable(question, pending.signal);
            if (pending.signal.aborted) return;
            const data = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
            if (!valid(question || data?.question, data?.outcomes)) throw new SyntaxError();
            draft.question = question || data.question.trim();
            draft.outcomes = data.outcomes.map(s => s.trim());
        } catch (error) {
            if (!pending.signal.aborted) draft.error = error instanceof SyntaxError
                ? '骰表格式不正确，请重试或手动填写四个不同的结果。' : error.message;
        } finally {
            if (controller === pending) cancel();
        }
    }
    function toss(random) {
        if (!ready.value || busy.value || draft.loading || draft.rolling) return;
        draft.error = '';
        draft.rolling = true;
        const roll = random({ min: 1, max: 10 }).value;
        timer = setTimeout(() => {
            draft.roll = roll;
            draft.rolling = false;
        }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 650);
    }
    function confirm() {
        if (!draft.roll || !ready.value || busy.value || draft.rolling) return;
        const record = { version: 1, question: draft.question.trim(), roll: draft.roll,
            outcomes: draft.outcomes.map(s => s.trim()) };
        const result = record.outcomes[hitIndex(record.roll)];
        reset();
        return submit(`【本轮剧情裁定】${record.question} → ${result}。请直接演绎已确定的结果，不再判定，不提骰子或选项，不替玩家行动。`, record);
    }
    return reactive({ draft, ready, ranges, hitIndex, isRecord, reset, cancel, generate, toss, confirm });
};
