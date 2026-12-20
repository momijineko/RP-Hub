import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = {
    RPHubBuiltinContent: {},
    RPHubUtils: { generateUUID: () => 'test' }
};
globalThis.document = { currentScript: { src: new URL('../../assets/js/core-utils.js', import.meta.url).href } };
await import('../../assets/js/core-utils.js');
await import('../../assets/js/data-services.js');
await import('../../assets/js/tavern-compat.js');
const cards = window.RPHubCardUtils;
const compat = window.RPHubTavernCompat;
const context = window.RPHubContextUtils;
const row = { id: 17, comment: 'marker', content: 'text', keys: ['blue'], secondary_keys: ['green'],
    extensions: { selectiveLogic: 3, role: 2, position: 4 } };
const normalize = entry => cards.normalizeWorldInfoEntry(entry, { systemNames: [] });

test('character regex projection retains slash, worldbook, reasoning and capture trims', () => {
    const rule = { regex: '(a)', placement: [3, 5, 6, 9], trimStrings: ['prefix', 2] };
    const projected = compat.surface({ regexScripts: [rule, { ...rule, scope: 'global' }] }, {}, [], {});
    assert.equal(projected.regex.length, 1);
    assert.deepEqual(projected.regex[0].placement, [3, 5, 6]);
    assert.deepEqual(projected.regex[0].trimStrings, ['prefix']);
});

test('UID, secondary keywords and role survive native worldbook import and export', () => {
    const native = normalize(row);
    assert.deepEqual(normalize(cards.toWorldInfoExportEntry(native)), native);
    const raw = compat.originalBook([normalize({}), native, native, normalize({id: 0})]);
    assert.deepEqual(raw.map(e => e.uid), [1, 17, 2, 0]);
    assert.equal(raw[1].role, 2);
    assert.deepEqual(raw[1].keysecondary, ['green']);
    assert.equal(raw[1].selectiveLogic, 3);
    const empty = normalize({ uid: 0, role: 0, secondary_keys: [], selectiveLogic: 2 });
    assert.deepEqual(normalize(cards.toWorldInfoExportEntry(empty)), empty);
    assert.equal(empty.selectiveLogic, 2);
    assert.equal(empty.tavernRole, 0);
});

function matchesWorldbook(entry, text, override = {}) {
    const native = normalize({ scanDepth: 5, content: 'matched', ...entry });
    const original = compat.originalBook([native]);
    const book = compat.parseBook(JSON.stringify([{ ...original[0], ...override }]));
    const projected = compat.projectBook([native], book, original);
    return context.resolveWorldInfoEntries(projected, [{ content: text }], { scanDepth: 5, maxDepth: 10 })
        .entries.length === 1;
}

test('secondary regex matches follow all four selective logic modes', () => {
    const entry = { keys: ['activate'], secondaryKeys: ['/cat\\d+/', '/blue\\d+/'], useRegex: true };
    for (const [text, expected] of [
        ['activate', [false, true, true, false]],
        ['activate cat12', [true, true, false, false]],
        ['activate cat12 BLUE3', [true, false, false, true]],
        ['cat12 BLUE3', [false, false, false, false]]
    ]) {
        assert.deepEqual([0, 1, 2, 3].map(selectiveLogic =>
            matchesWorldbook({ ...entry, selectiveLogic }, text)), expected, text);
    }
});

test('only unchanged original regex lists compile; other lists match literally', () => {
    const entry = { keys: ['/start\\d+/'], secondaryKeys: ['/cat\\d+/'], useRegex: true, selectiveLogic: 3 };
    assert.equal(matchesWorldbook(entry, 'start2 cat12'), true);
    const literal = { ...entry, keys: ['activate'], useRegex: false };
    assert.equal(matchesWorldbook(literal, 'activate cat12'), false);
    assert.equal(matchesWorldbook(literal, 'activate /cat\\d+/'), true);
    const changedSecondary = { keysecondary: ['/blue\\d+/'], useRegex: true };
    assert.equal(matchesWorldbook(entry, 'start2 blue3', changedSecondary), false);
    assert.equal(matchesWorldbook(entry, 'start2 /blue\\d+/', changedSecondary), true);
    const changedPrimary = { key: ['/new\\d+/'] };
    assert.equal(matchesWorldbook(entry, 'new5 cat12', changedPrimary), false);
    assert.equal(matchesWorldbook(entry, '/new\\d+/ cat12', changedPrimary), true);
    assert.equal(matchesWorldbook(entry, 'start2 cat12', { uid: 999 }), false);
});

test('book changes cannot set host scope, enable script bindings or create host regexes', () => {
    const local = normalize(row), global = { ...local, scope: 'global' };
    const original = compat.originalBook([local]);
    const parse = entries => compat.parseBook(JSON.stringify(entries));
    const changed = parse([{ ...original[0], key: ['/key/'], scope: 'global', useRegex: true,
        extra: { annotations: 'metadata' } }]);
    const projected = compat.projectBook([global, local], changed, original);
    assert.equal(projected[0], global);
    assert.equal(projected[1].scope, 'character');
    assert.equal(projected[1].useRegex, false);
    assert.equal(projected[1].tavern.role, 'assistant');
    assert.deepEqual(changed[0].extra, { annotations: 'metadata' });
    assert.throws(() => parse([...original, ...original]));
    for (const invalid of [{uid: -1}, {key:[{}]}, {position:7}, {role:4}, {content:{}},
        {extra:{tavern_helper:{scripts:[]}}}, {content:'x'.repeat(4000000)}]) {
        assert.throws(() => parse([{ ...original[0], ...invalid }]));
    }
});

test('injection respects order, protected prefix, scanning-only prompts and host limits', () => {
    const base = [{content:'system'}, {content:'card'}, {content:'chat'}];
    const prompt = { content:'A', depth:1, role:0, position:1, scan:false };
    const parse = rows => compat.parsePrompts(JSON.stringify(rows));
    const entries = parse([prompt, {...prompt, content:'B'}, {...prompt, content:'C', depth:0},
        {...prompt, content:'D', position:-1, scan:true}, {...prompt, content:'E', depth:999}]);
    assert.deepEqual(compat.inject(base, entries, 2).map(p => p.content), ['system', 'card', 'E', 'A', 'B', 'chat', 'C']);
    assert.equal(base.length, 3);
    assert.throws(() => parse(Array(33).fill(prompt)));
    for (const invalid of [{depth:-1}, {position:0}, {role:'system'}, {content:'x'.repeat(32001)}]) {
        assert.throws(() => parse([{...prompt, ...invalid}]));
    }
});

test('plain HTML keeps the native renderer; explicit helper panels can opt in without a script list', () => {
    assert.equal(cards.hasHelperScripts({first_mes:'<body><script>void 0</script></body>'}), false);
    assert.equal(cards.hasHelperScripts({first_mes:'<body><script>SillyTavern.getContext()</script></body>'}), true);
    const panel = {placement:[2], replacement:'<script>TavernHelper.getChatMessages(0)</script>'};
    assert.equal(cards.hasHelperScripts({regexScripts:[panel]}), true);
    assert.equal(cards.hasHelperScripts({regexScripts:[{...panel, disabled:true}]}), false);
});

test('session library validates bindings, isolates UID spaces and deduplicates active books', () => {
    const entries = compat.originalBook([normalize(row)]);
    const extra = { name: 'extra', entries: [{ ...entries[0], content: 'extra' }] };
    const base = { books:[extra], primary:'card', additional:['extra'], global:['extra'], chat:'extra' };
    const library = compat.parseLibrary(JSON.stringify(base));
    const projected = compat.projectLibrary([normalize(row)], entries, entries, library);
    assert.deepEqual(projected.map(e => [e.uid, e.content]), [[17, 'text'], [undefined, 'extra']]);
    for (const change of [{ primary:'invalid' }, { books:[extra, extra] }, { chat:'other' }, { global:[42] },
        { books:[{...extra, name:'card'}] }, { additional:['extra','extra'] }, { books: Array(17).fill(extra) }]) {
        assert.throws(() => compat.parseLibrary(JSON.stringify({ ...base, ...change })));
    }
});
