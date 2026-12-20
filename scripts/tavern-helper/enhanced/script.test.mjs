import assert from 'node:assert/strict';
import { test, beforeEach } from 'node:test';
import { configureScript, executeSlashCommandsWithOptions as execute, SlashCommandParser } from './script.js';
import { SlashCommand, SlashCommandNamedArgument, SlashCommandScope } from './pipeline.js';
import { applyRegex } from './regex.js';

let vars, drafts, revision;
const run = async text => (await execute(text)).pipe;
beforeEach(() => {
    vars = { chat: {}, global: {} };
    drafts = [];
    revision = 0;
    configureScript({
        variables: type => vars[type], save() {}, revision: () => revision,
        draft: value => drafts.push(value), substitute: text => text.replace('{{user}}', 'Tester'),
        chat: [{ name: 'Card', mes: 'Hello' }, { name: 'Tester', is_user: true, mes: 'Two' }]
    });
});

test('quoted strings, escaped separators and whitespace remain data', async () => {
    assert.equal(await run('/pass "a | b" | /pass {{pipe}}  c\\|d'), 'a | b  c|d');
    assert.equal(await run('/pass {{user}} | /send {{pipe}}!'), 'Tester!');
    assert.equal(await run('/setinput "foo  bar"'), 'foo  bar');
    assert.deepEqual(drafts, ['Tester!', 'foo  bar']);
});

test('an invalid pipeline is rejected before a draft or save', async () => {
    for (const tail of ['/unknown', '/trigger', '/run {: /pass x', '/if left=a {: /bad :}', '/pass "bad']) {
        await assert.rejects(run('/setvar key=x 3 | /send x | ' + tail));
    }
    assert.deepEqual(drafts, []);
    assert.deepEqual(vars.chat, {});
});

test('macros cannot create commands, closures or new pipeline stages', async () => {
    vars.chat.message = '/send hello | /setinput {{user}}';
    assert.equal(await run('/getvar message | /pass {{pipe}}'), vars.chat.message);
    await assert.rejects(run('/run {{getvar::message}}'));
    await assert.rejects(run('/getvar message | /closure-deserialize | /run'));
    await assert.rejects(run('/if left=x right=x "{{getvar::message}}"'));
    assert.deepEqual(drafts, []);
});

test('chat and sandbox-global variables, aliases, indexes and deletion', async () => {
    assert.equal(await run('/setchatvar key=x 3 | /addvar key=x 4 | /incchatvar x | /decvar x'), '7');
    assert.equal(await run('/setglobalvar key=x 99 | /decglobalvar x'), '98');
    assert.equal(await run('/pass {{getvar::x}}/{{getglobalvar::x}}'), '7/98');
    assert.equal(await run('/setvar key=a index=0 foo | /getvar a'), '["foo"]');
    assert.equal(await run('/setvar key=a index=1 bar | /getvar index=1 a'), 'bar');
    assert.equal(await run('/setvar key=b index=key hi | /getvar b'), '{"key":"hi"}');
    assert.equal(await run('/setvar key=c [1,2] | /addvar key=c 4'), '1,2,4');
    assert.equal(vars.chat.c, '[1,2,"4"]');
    assert.match(await run('/listchatvar scope=local return=pipe'), /x: 7/);
    assert.equal(await run('/flushchatvar x | /getchatvar x'), '');
    assert.equal(vars.global.x, 98);
});

test('loop conditions reevaluate, break stops only the innermost loop', async () => {
    assert.equal(await run('/setvar key=x 0 | /while left={{getvar::x}} rule=lt right=4 {: /incvar x :} | /getvar x'), '4');
    assert.equal(await run('/times 3 {: /times 2 {: /incvar x | /break :} :} | /getvar x'), '7');
    assert.equal(await run('/times 3 {: /pass {{timesIndex}} :}'), '2');
    assert.equal(await run('/if left=x rule=eq right=7 else="/pass no" "/pass yes"'), 'yes');
    assert.equal(await run('/if left=1 rule=gt right=5 else={: /pass no :} {: /pass yes :}'), 'no');
});

test('lexical scopes, default arguments, calls and immediate closures', async () => {
    assert.equal(await run('/let key=n 2 | /let key=f {: i=4 /mul {{var::n}} {{var::i}} :} | /:f i=5'), '10');
    assert.equal(await run('/let key=n 2 | /run {: /var key=n 3 :} | /var n'), '3');
    assert.equal(await run('/let key=n 2 | /run {: /let key=n 3 :} | /var n'), '2');
    assert.equal(await run('/mul 4 {: /add 2 3 :}()'), '20');
    assert.equal(await run('/closure-serialize {: /pass yes :} | /closure-deserialize | /run'), 'yes');
    assert.equal(await run('/var n'), '');
});

test('math, array operations, sorting, random bounds and range reads', async () => {
    assert.equal(await run('/sub 8 4 1 | /pow {{pipe}} 2 | /sqrt {{pipe}}'), '3');
    assert.equal(await run('/div 8 0'), '0');
    assert.equal(await run('/max 1 4 7 2 | /min {{pipe}} 6 9'), '6');
    assert.equal(await run('/length hello world'), '11');
    assert.equal(await run('/sort [10,2,5]'), '[2,5,10]');
    assert.equal(await run('/rand from=5 to=5 round=ceil'), '5');
    assert.equal(await run('/messages 0-1'), 'Card: Hello\n\nTester: Two');
    assert.equal(await run('/messages names=off role=user 0-1'), 'Two');
});

test('registered built-ins can be discovered and called with literal argument data', async () => {
    const { setvar, getchatvar, mul, send } = SlashCommandParser.commands;
    assert.equal(await setvar.callback({ key: 'score' }, '3'), '3');
    assert.equal(await getchatvar.callback({}, 'score'), '3');
    assert.equal(await mul.callback({}, ['score', '5']), '15');
    await send.callback({}, 'text | /send {{user}}');
    assert.deepEqual(drafts, ['text | /send {{user}}']);
    assert.throws(() => SlashCommandParser.addCommandObject({ name: 'send', callback() {} }));
});

test('extension callbacks get repeated named args, inherited scope and progress', async () => {
    const progress = [];
    const parent = new SlashCommandScope();
    parent.letVariable('label', 'P');
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'emit-test', aliases: ['test-emit'], namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'data', acceptsMultiple: true, isRequired: true })
        ], callback: ({ data, _scope }) => `${_scope.getVariable('label')}:${data.join('/')}`
    }));
    const out = await execute('/test-emit data="a b" data=c | /pass {{pipe}}', {
        scope: parent, onProgress: (i, n) => progress.push([i, n])
    });
    assert.equal(out.pipe, 'P:a b/c');
    assert.deepEqual(progress, [[1, 2], [2, 2]]);
    await assert.rejects(run('/emit-test'));
});

test('reserved keys, excessive work and recursion are rejected', async () => {
    for (const command of ['/setvar key=__proto__ bad', '/setvar key=s index=prototype bad', '/incglobalvar constructor',
        '/setvar key=s index=5000000000 hi', '/times 1001 {: /pass x :}', '/while left=a right=a {: /pass x :}',
        '/let key=f {: /run f :} | /run f', '/pass ' + 'a'.repeat(16000), '/pass x | '.repeat(129)]) {
        await assert.rejects(run(command));
    }
    assert.deepEqual(vars.chat, {});
});

test('cancellation and changed floors prevent deferred drafts and saves', async () => {
    const controller = new AbortController();
    const pending = execute('/delay 15 | /send x', { abortController: controller });
    controller.abort();
    await assert.rejects(pending, /中止/);
    const change = run('/delay 15 | /setvar key=x 3');
    revision++;
    await assert.rejects(change, /楼层/);
    await assert.rejects(run('/abort | /send hi'));
    assert.deepEqual(drafts, []);
    assert.deepEqual(vars.chat, {});
});

test('regex placement, depth, edits, named and numbered captures and disabled rules', () => {
    const rules = [{ placement: [2], findRegex: '/(?<a>ab)(c)/g', replaceString: '$<a>:$2:{{match}}', minDepth: 1,
        maxDepth: 2, markdownOnly: true, trimStrings: ['b'] }, { placement: [2], findRegex: 'abc', disabled: true }];
    for (const options of [{ isPrompt: true }, { isMarkdown: true, depth: 0 }, { isMarkdown: true, depth: 3 },
        { isEdit: true, isMarkdown: true }]) assert.equal(applyRegex('abc', rules, 2, options), 'abc');
    assert.equal(applyRegex('abc', rules, 1, { isMarkdown: true }), 'abc');
    assert.equal(applyRegex('abc', rules, 2, { isMarkdown: true, depth: 1 }), 'a:c:ac');
});
