import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

globalThis.window = { RPHubBuiltinContent: {} };
globalThis.document = { currentScript: { src: new URL('../assets/js/core-utils.js', import.meta.url).href } };
await import('../assets/js/core-utils.js');
const cards = window.RPHubCardUtils;
const greetings = ['开场 A', '  {{user}}\r\n**B** ', '<html><body>C</body></html>', 'D', 'E'];
const sample = { name: '测试', first_mes: greetings[0], alternate_greetings: greetings.slice(1) };

test('JSON preserves order and literal HTML, whitespace and macros', () => {
    for (const source of [sample, { data: sample }]) {
        const imported = cards.parseImportedCharacterCard(source);
        const exported = JSON.parse(JSON.stringify(cards.buildCharacterCardData(imported)));
        assert.deepEqual(cards.playableGreetings(exported.data), greetings);
    }
});

test('card dialogue examples and workshop prompt fields survive a round trip', () => {
    const fields = { mes_example: '<START>\n{{char}}: Hi', system_prompt: 'System', post_history_instructions: 'After' };
    const imported = cards.parseImportedCharacterCard({ data: { ...sample, ...fields } });
    const exported = cards.buildCharacterCardData(imported).data;
    for (const [key, value] of Object.entries(fields)) assert.equal(exported[key], value);
});

test('legacy and malformed greetings do not create empty turns', () => {
    assert.deepEqual(cards.playableGreetings({ first_message: '旧卡' }), ['旧卡']);
    assert.deepEqual(cards.playableGreetings({ first_mes: ' ', alternate_greetings: [null, 1, 'B', ''] }), ['B']);
    assert.deepEqual(cards.playableGreetings({ alternate_greetings: 'not an array' }), []);
    assert.deepEqual(cards.greetingFields({ first_mes: 'A' }).alternate_greetings, []);
});

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBAp+bvV0AAAAASUVORK5CYII=', 'base64');
const chunk = (bytes, key, data) => cards.injectPngTextChunk(bytes, key, cards.encodeBase64Utf8(JSON.stringify(data)));
const read = bytes => cards.parseImportedCharacterCard(cards.parsePngCharacterData(bytes).data);

test('JPEG covers are recognized even with a PNG name, MIME type or trailing bytes', async () => {
    const jpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
    for (const [name, type] of [['cover.jpg', 'image/jpeg'], ['cover.png', 'image/png']]) {
        const file = new File([jpeg, new Uint8Array(24)], name, { type });
        await assert.rejects(cards.readCharacterCardFile(file), /JPG.*PNG\/JSON/);
    }
});

test('a bare PNG and invalid JSON cannot create blank characters', async () => {
    await assert.rejects(cards.readCharacterCardFile(new File([png], 'cover.jpg')), /PNG 中未找到/);
    await assert.rejects(cards.readCharacterCardFile(new File(['{}'], 'empty.json')), /JSON 中未找到/);
    await assert.rejects(cards.readCharacterCardFile(new File(['{'], 'bad.json')), /JSON 格式错误/);
});

test('JSON cards are detected from their contents, including BOM and leading spaces', async () => {
    const file = new File(['\uFEFF \r\n', JSON.stringify({ data: sample })], 'card.jpg', { type: 'image/jpeg' });
    const { data, avatarUrl } = await cards.readCharacterCardFile(file);
    assert.equal(avatarUrl, null);
    assert.deepEqual(cards.playableGreetings(cards.parseImportedCharacterCard(data)), greetings);
});

test('PNG prefers valid ccv3, falls back to chara and round-trips exported data', () => {
    const legacy = chunk(png, 'chara', { first_mes: 'old' });
    assert.equal(read(cards.injectPngTextChunk(legacy, 'ccv3', 'corrupt')).first_mes, 'old');
    assert.equal(read(chunk(legacy, 'ccv3', {})).first_mes, 'old');
    const v3 = read(chunk(legacy, 'ccv3', { data: sample, spec: 'chara_card_v3' }));
    assert.deepEqual(cards.playableGreetings(v3), greetings);
    assert.deepEqual(cards.playableGreetings(read(chunk(png, 'chara', cards.buildCharacterCardData(v3)))), greetings);
});

test('third-party scripts and variables survive edits without replacing native fields', () => {
    const helper = { scripts: [{ enabled: true, content: 'throw Error("inert")' }], variables: { score: 1 } };
    const raw = {
        extensions: { plugin: { version: 1 } },
        data: {
            ...sample,
            extensions: { tavern_helper: helper, regex_scripts: [{ regex: 'old' }], rp_hub_ui_templates: [{ name: 'old' }] }
        }
    };
    const imported = cards.parseImportedCharacterCard(raw);
    assert.equal(cards.hasHelperScripts(imported), true);
    imported.regexScripts = [];
    imported.uiTemplates = [];
    const exported = cards.buildCharacterCardData(imported);
    assert.deepEqual(exported.data.extensions.regex_scripts, []);
    assert.deepEqual(exported.data.extensions.rp_hub_ui_templates, []);
    const roundTrip = read(chunk(png, 'chara', exported));
    assert.deepEqual(roundTrip.extensions, { plugin: { version: 1 }, tavern_helper: helper });
    helper.scripts[0].enabled = false;
    assert.equal(cards.hasHelperScripts(raw.data), false);
    assert.equal(cards.hasHelperScripts(imported), true);
    assert.equal(cards.hasHelperScripts(sample), false);
});

test('text fallback keeps option bodies, not loader scripts or variable updates', () => {
    const menu = '```html\r\n<!DOCTYPE html><body><script>getChatMessages()</script></body>\r\n```';
    const options = '<content>Story</content>\r\n<option>A. One\r\nB. Two</option>\r\n</panel>';
    const state = '<UpdateVariable><initvar>private</initvar></UpdateVariable><StatusPlaceHolderImpl/>';
    assert.equal(cards.greetingLabel(menu), '交互界面');
    assert.equal(cards.helperText('<content>Story</content>\r\n【【】】'), 'Story');
    assert.equal(cards.helperText(options), 'Story\n\nA. One\r\nB. Two');
    assert.equal(cards.helperText('<MY_STORY>Story</MY_STORY><MY_OPTION_1>One</MY_OPTION_1>' + state), 'Story\n\nOne');
    assert.equal(cards.helperText('Text<UpdateVariable>partial'), 'Text');
    assert.equal(cards.helperText('Text\n```\n<body><script>load()</script></body>\n```'), 'Text');
});

test('static opening formatting keeps closing tags but strips control blocks', () => {
    const formatted = '<div style="background-color:pink">\n<p>Story<br><b>Bold</b>\n</p>\n</div>';
    assert.equal(cards.helperText(formatted + '\n<initvar>hidden</initvar>\n</panel>', true), formatted);
    assert.equal(cards.greetingLabel(formatted), 'StoryBold');
});

test('static HTML fences keep greeting content but interactive loaders remain hidden', () => {
    const note = '<p><b>StaticNote</b></p>';
    const body = `<!doctype html><html><head><title>Hidden</title></head><body>${note}</body></html>`;
    for (const fence of ['```', '~~~']) {
        const message = `${fence}html\r\n${body}\r\n${fence}`;
        assert.equal(cards.helperText(message, true), note);
        assert.equal(cards.greetingLabel(message), 'StaticNote');
        assert.equal(cards.helperText(`First\n${message}\nLast`, true).replace(/\s+/g, ''), `First${note}Last`);
        assert.equal(cards.helperText(`${fence}html\n<body><script>load()</script></body>\n${fence}`, true), '');
    }
});

test('mixed HTML fences keep only static notes in either order', () => {
    const note = '~~~html\n<body><b>Note</b></body>\n~~~';
    const menu = '```html\n<body><button>Choice</button><script>load()</script></body>\n```';
    for (const text of [`${note}\n${menu}`, `${menu}\n${note}`, `${menu}\n${note}\n${menu}`]) {
        assert.equal(cards.helperText(text, true), '<b>Note</b>');
        assert.equal(cards.greetingLabel(text), 'Note');
    }
    assert.equal(cards.helperText(`${note}\n${menu.slice(0, -3)}`, true), '<b>Note</b>');
});

test('full HTML notes omit the document head; labelled panels may start with a section or comment', () => {
    const html = '<!doctype html><html><head><title>Hidden</title></head><body><b>Visible</b></body></html>';
    assert.equal(cards.helperText(html, true), '<b>Visible</b>');
    assert.equal(cards.greetingLabel(html), 'Visible');
    const menu = '~~~html\n<!-- Intro --><section><button>Go</button><script>createChatMessages([])</script></section>\n~~~';
    assert.equal(cards.hasHelperScripts({ first_mes: menu }), true);
    assert.equal(cards.helperText(menu, true), '');
    assert.equal(cards.helperText('```js\nconst s = "<b>text</b>";\n```', true), '```js\nconst s = "<b>text</b>";\n```');
});

test('unfenced menus hide controls without losing plain story and options', () => {
    const controls = '<body><form><button>Start</button><input><output></output></form><script>getChatMessages()</script></body>';
    assert.equal(cards.helperText(controls, true), '');
    assert.equal(cards.helperText(`<content>Story</content>${controls}<option>Choose</option>`, true), 'Story\n\nChoose');
    assert.equal(cards.helperText('<main><section>Note</section></main>', true), 'Note');
});

test('sample PNG survives import and export', { skip: !process.env.RPHUB_SAMPLE_PNG }, () => {
    const original = read(readFileSync(process.env.RPHUB_SAMPLE_PNG));
    const texts = cards.playableGreetings(original);
    assert.ok(texts.length > 1);
    const roundTrip = read(chunk(png, 'chara', cards.buildCharacterCardData(original)));
    assert.deepEqual(cards.playableGreetings(roundTrip), texts);
    assert.deepEqual(roundTrip.extensions, original.extensions);
});
