import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.window = {};
await import('../../assets/js/tavern-templates.js');
const { render, expand } = window.RPHubTavernTemplates;
const context = score => ({
    floor: { stat_data: { record: { score }, list: ['one', 'two'] } },
    state: { chat: { count: 0, enabled: true }, extension: { variables: { global: { mode: 'demo' } } } }
});

test('worldbook thresholds choose exactly one branch, including zero and negative scores', () => {
    const text = `<%_ if (getvar('stat_data.record.score') < -50) { _%>
        low
    <%_ } else if (getvar('stat_data.record.score') < 0) { _%>
        negative
    <%_ } else if (getvar('stat_data.record.score') <= 40) { _%>
        medium
    <%_ } else { _%>
        high
    <%_ } _%>`;
    for (const [n, expected] of [[-51, 'low'], [-50, 'negative'], [-1, 'negative'], [0, 'medium'], [40, 'medium'], [41, 'high']]) {
        assert.equal(render(text, context(n)), expected);
    }
    assert.equal(render(text, context([-10, 'description'])), 'negative');
});

test('nested branches, array paths and alternate variable scopes', () => {
    const text = `<% if (getvar('enabled')) { %><% if (getglobalvar("mode") === 'demo') { %>`
        + `<%= get_message_variable("list[1]") %>:{{getvar::count}}/{{get_message_variable::record.score}}`
        + `<% } else { %>no<% } %><% } %>`;
    assert.equal(render(text, context(7)), 'two:0/7');
    const disabled = context(0);
    disabled.state.chat.enabled = false;
    assert.equal(render(text, disabled), '');
    assert.equal(render('{{format_message_variable::stat_data.record}}', context(1)), '{"score":1}');
    assert.equal(render('{{random::a::a}}{{::b::b}}', context(1)), 'ab');
    assert.equal(expand('{{random::a::a}}', context(1)), '{{random::a::a}}');
});

test('template values stay literal, and unknown code or malformed blocks fail closed', () => {
    const value = '<%= getvar("enabled") %>{{getvar::count}}';
    assert.equal(render('{{get_message_variable::record.score}}', context(value)), value);
    assert.equal(render('<%= getvar("record.score") %>', context(value)), value);
    assert.equal(render('<%= getvar("constructor.name") %>', context(1)), '');
    for (const text of [
        '<% unknown() %>', '<%= getvar("count") + 1 %>', '<% if (getvar("enabled")) { %>',
        '<% } %>', '<% if (getvar("count")) { %>a<% } else { %>b<% } else { %>c<% } %>', '<% open'
    ]) assert.throws(() => render(text, context(0)));
});
