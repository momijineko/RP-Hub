import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, resolve, sep } from 'node:path';
import { chromium } from 'playwright-core';
import { checkCompat } from './compat-check.mjs';
import { checkEnhanced } from './enhanced/check.mjs';
import { checkSessions } from './session-check.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const bundled = process.env.RPHUB_WEB_ROOT;
const webRoot = bundled ? resolve(bundled) + sep : root;
const origin = bundled ? 'https://localhost' : 'http://localhost:43131';
const appUrl = process.env.LOCAL_FILE ? pathToFileURL(join(webRoot, 'index.html')).href : origin + '/index.html';
const panel = 'https://cdn.jsdelivr.net/gh/example/panel/dist/start/index.html';
const statusPanel = 'https://cdn.jsdelivr.net/gh/example/panel/dist/status/index.html';
const fixtureUrls = new Set();
const trustedPanels = process.env.TRUSTED_PANELS === '1';
const enhancedCards = process.env.ENHANCED_CARDS === '1';
const width = Number(process.env.WIDTH || 390);
const vendor = [
    ['tailwindcss.com', 'tailwind.js'], ['vue.global.prod.js', 'vue.global.prod.js'],
    ['marked.min.js', 'marked.umd.js'], ['purify.min.js', 'purify.min.js'],
    ['Sortable.min.js', 'Sortable.min.js'], ['full.min.css', 'daisyui.css'], ['jquery.min.js', 'jquery.min.js'],
    ['localforage.min.js', 'localforage.min.js']
];
const mvu = "import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js';";
const schema = `import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js';
export const Schema=z.object({points:z.number(),level:z.number().default(3)});
$(()=>registerMvuSchema(Schema));`;
const listener = `eventOn(tavern_events.MESSAGE_RECEIVED,id=>updateVariablesWith(v=>({...v,received:id})));`;
const captureText = `Ticket 'alpha' <b>example</b> & "notes"`;
const captureCard = {
    name: 'Capture test',
    first_mes: `<STORY>Chapter one</STORY><PICK>${captureText}</PICK>`,
    alternate_greetings: ['<DATA>Keep original</DATA>'],
    extensions: {
        tavern_helper: { scripts: [{ enabled: true, content: mvu }] },
        regex_scripts: [
            { placement: [2], findRegex: '<STORY>(.*?)</STORY><PICK>(.*?)</PICK>',
                replaceString: `<body><div>$1</div><button onclick="setInput('$2')">$2</button>
                    <script>localStorage.setItem('mode','light')</script></body>` },
            { placement: [2], findRegex: '<DATA>(.*?)</DATA>',
                replaceString: `<body><a href="$1">Bad</a><script>void 0</script></body>` }
        ]
    }
};
const card = {
    name: '隔离测试', first_mes: `\`\`\`html
<body><button id="go">第二幕</button><script>
document.querySelector('#go').onclick=()=>{
const a=getChatMessages('0',{include_swipe:true})[0];
if (a.swipes.length !== getChatMessages('0',{include_swipes:true})[0].swipes.length) throw Error('swipe');
setChatMessage(a.swipes[1],0,{swipe_id:1})};
</script></body>\`\`\``,
    alternate_greetings: ['Act two\n<initvar>\npoints: 7\n</initvar>\n【【】】<StatusPlaceHolderImpl/>'],
    character_book: { entries: [
        { comment: '[initvar]', enabled: false, content: 'points: 2' },
        { comment: 'context', constant: true, enabled: true, content: 'POINTS={{format_message_variable::stat_data.points}}' },
        { comment: 'condition', constant: true, enabled: true, content:
            `<%_ if (getvar('stat_data.points') < 8) { _%>LOW_COUNT<%_ } else { _%>COUNT=<%= getvar('stat_data.points') %>/<%-
                get_message_variable('points') %><%_ } _%>` },
        { comment: 'unsupported', constant: true, enabled: true, content: '<% throw Error() %>BAD_TEMPLATE' }
    ] },
    extensions: {
        tavern_helper: { scripts: [schema, mvu, listener].map(content => ({ enabled: true, content })), variables: { mark: 4 } },
        regex_scripts: [{ placement: [2], markdownOnly: true, findRegex: '【【】】',
            replaceString: `\`\`\`\n<body><script>$('body').load('${panel}')</script></body>\n\`\`\`` },
        { placement: [2], markdownOnly: true, findRegex: '<StatusPlaceHolderImpl/>',
            replaceString: `<body><script>$('body').load('${statusPanel}')</script></body>` }]
    }
};
const browser = await chromium.launch({ channel: process.env.CHANNEL || 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width, height: 860 }, isMobile: width < 500 });
const errors = [], requests = [], downloads = [];
let rejectDialog = false, failRefresh = false;
let dialogCount = 0, lastDialog = '';
page.on('dialog', async d => {
    lastDialog = d.message();
    const kind = `${++dialogCount}: ${d.type()} ${d.message().slice(0, 7)} (${rejectDialog ? 'dismiss' : 'accept'})`;
    if (process.env.TRACE_DIALOGS) console.log(kind);
    try { await (rejectDialog ? d.dismiss() : d.accept()); }
    catch (error) { errors.push(`${kind}: ${error.message}`); }
});
async function expectRisk(action, ...details) {
    const count = dialogCount;
    await action();
    assert.equal(dialogCount, count + 1);
    assert.equal(lastDialog.split('风险提示').length, 2);
    for (const text of ['读取当前会话', '不能保证断网', '发送到外部', '可信来源', ...details]) {
        assert.ok(lastDialog.includes(text), `Missing authorization notice: ${text}`);
    }
}
page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
page.on('console', m => {
    if (m.type() === 'error' && !/Failed to load|fetch|models|Loading the (image|stylesheet).*Content Security Policy/i.test(m.text())) {
        console.error(m.text().slice(0, 160));
    }
});
page.setDefaultTimeout(7500);
await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.protocol === 'file:') {
        if (url.pathname.endsWith('/tavern-helper/runtime.js')) downloads.push('runtime');
        return route.continue();
    }
    const lib = vendor.find(([match]) => url.href.includes(match));
    if (lib && !bundled) return route.fulfill({ path: join(root, 'mobile/www/assets/vendor', lib[1]) });
    if (fixtureUrls.has(url.href)) {
        const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12000) });
        assert.equal(res.ok, true);
        assert.equal(res.headers.get('access-control-allow-origin'), '*');
        return route.fulfill({ contentType: 'text/html', headers: { 'Access-Control-Allow-Origin': '*' }, body: await res.text() });
    }
    if (url.href === statusPanel) {
        downloads.push(statusPanel);
        if (failRefresh || downloads.filter(u => u === statusPanel).length === 1) return route.fulfill({ status: 503 });
        return route.fulfill({ contentType: 'text/html', headers: { 'Access-Control-Allow-Origin': '*' },
            body: `<body><output></output><script>
                const render = () => document.querySelector('output').textContent =
                    substituteMacros('{{get_message_variable::points}}');
                render(); eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, render);
            </script></body>` });
    }
    if (url.href === panel) {
        downloads.push(panel);
        return route.fulfill({ contentType: 'text/html', headers: { 'Access-Control-Allow-Origin': '*' },
            body: `<body><button>Draft</button><button id="pick">Choice</button><button id="submit">Start</button><script type="module">
                import{createPinia as p}from'https://testingcf.jsdelivr.net/npm/pinia/+esm';
                document.querySelector('#pick').onclick=()=>window.parent.$('#send_textarea').val('choice').trigger('input');
                document.querySelector('#submit').onclick=async()=>{
                    try {
                        const text=await generate({user_input:'test draft',should_silence:true});
                        await createChatMessages([{role:'assistant',message:text}]);
                        console.info('approved-reply:'+text.startsWith('Reply'));
                    } catch { document.querySelector('#submit').dataset.cancelled='yes'; }
                };
                p(); document.querySelector('button').onclick=async()=>{
                    const v=TavernHelper.getVariables({type:'message'});
                    v.stat_data.points++; replaceVariables(v,{type:'message'});
                    await createChatMessages([{role:'user',message:'test draft'}]);
                }</script></body>` });
    }
    if (url.pathname.endsWith('/chat/completions')) {
        requests.push(route.request().postDataJSON());
        const content = requests.length > 3 ? 'Profile saved.' : "Reply\n<UpdateVariable>\n_.add('points', 2);\n</UpdateVariable>";
        return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' },
            json: { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] } });
    }
    if (url.origin === origin) {
        if (url.pathname.endsWith('/runtime.js')) downloads.push('runtime');
        const file = resolve(webRoot, '.' + url.pathname);
        if (process.env.ENHANCED_ONLY && url.pathname === '/index.html' && !bundled) {
            const html = readFileSync(file, 'utf8').replace('<head>', '<head><meta name="rphub-tavern-updates" content="site">');
            return route.fulfill({ contentType: 'text/html', body: html });
        }
        if (file.startsWith(webRoot) && existsSync(file) && !file.endsWith(sep)) return route.fulfill({ path: file });
    }
    return route.abort();
});
await page.addInitScript(() => {
    if (self !== top) return;
    localStorage.setItem('roleplay_hub_update_id:momijineko', '99999');
    window.traffic = [];
    window.MessageChannel = class extends MessageChannel {
        constructor() {
            super();
            const port = this.port1;
            const record = message => {
                if (!['save', 'update', 'sync'].includes(message?.type)) return;
                const { type, from, messages, floors, json } = message;
                traffic.push({ type, from, count: messages?.length, bytes: new TextEncoder().encode(JSON.stringify(message)).length,
                    floors: (json ? JSON.parse(json).floors : floors)?.map(pair => pair[0]) });
            };
            port.addEventListener('message', ({ data }) => record(data));
            const post = port.postMessage.bind(port);
            port.postMessage = (message, ...rest) => { record(message); post(message, ...rest); };
        }
    };
});
const vm = fn => page.evaluate(fn);
const wait = (fn, value) => page.waitForFunction(fn, value);
const attachApp = async () => {
    await wait(() => window.v = document.querySelector('#app')?.__vue_app__?._container?._vnode?.component?.proxy);
    await wait(() => !v.switchingConversation && (v.showUserSetupModal || v.currentCharacter));
};
const boot = async () => {
    await page.goto(appUrl, { waitUntil: 'domcontentloaded' });
    await attachApp();
    await page.evaluate(base => {
        v.showUserSetupModal = false; v.user.name = 'Tester'; v.showAutoImageGenModal = false;
        v.settings.replyAssistEnabled = false; v.memorySettings.enabled = false; v.settings.stream = false;
        v.settings.model = 'test'; v.settings.apiUrl = base + '/v1'; v.settings.apiKey = 'private-local';
    }, origin);
};
const load = async (data, i) => {
    await vm(() => v.showAddCharacterMenu = true);
    await page.locator('input[accept*=".png,.json"]').setInputFiles({
        name: 'card.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ data }))
    });
    await wait(i => v.currentCharacterIndex === i && v.switchingCharacterIndex === -1, i);
    await vm(() => v.showAutoImageGenModal = false);
};
const points = n => wait(n => v.tavernHelper.active && !v.tavernHelper.pending
    && v.chatHistory.at(-1)?.tavernVariables?.stat_data?.points === n, n);
const settings = page.locator('#tavern-helper-settings');
const click = text => settings.getByText(text, { exact: true }).click();
const helperHint = page.getByLabel('酒馆助手快捷入口');
const hintButton = name => helperHint.getByRole('button', { name, exact: true });
const grantToggle = settings.locator('label').filter({ has: page.getByLabel('授权当前角色卡') });
const extensions = settings.locator('#tavern-extensions');
const extension = key => extensions.locator(`[data-extension="${key}"]`);
const frame = page.frameLocator('.tavern-frame:not([hidden])').first();
const status = page.frameLocator('.tavern-frame:not([hidden])').last().locator('output');
const readyFrames = count => wait(count => document.querySelectorAll('.tavern-frame[data-ready]:not([hidden])').length === count, count);
async function authorizeFixture() {
    if (enhancedCards) {
        if (!await vm(() => v.tavernHelper.pack.enabled)) {
            await vm(() => v.currentView = 'settings');
            await page.locator('#tavern-package').getByRole('button', { name: '安装内置增强包' }).click();
            await wait(() => !!v.tavernHelper.pack.current && !v.tavernHelper.busy);
            await vm(() => v.tavernHelper.pack.toggle());
            await vm(() => v.currentView = 'chat');
        }
        await vm(() => v.tavernHelper.chooseMode('enhanced'));
    }
    await vm(() => v.tavernHelper.authorize());
    if (enhancedCards) await wait(() => v.tavernHelper.enhanced && v.tavernHelper.active);
}

async function checkLongChat(index) {
    await load({
        name: 'Long chat', first_mes: 'Introduction',
        extensions: {
            tavern_helper: { scripts: [{ enabled: true, content: listener }] },
            regex_scripts: [{ placement: [2], findRegex: '<TEST>', replaceString: `<body>
                <button id="write">Write</button><script>
                document.querySelector('#write').onclick = () => {
                    const first = getChatMessages('0')[0].message;
                    const early = getVariables({type:'message', message_id:17});
                    setChatMessages([{message_id:17, data:{...early, first}},
                        {message_id:getLastMessageId(), data:{updated:true}}]);
                };</script></body>` }]
        }
    }, index);
    await wait(() => v.tavernHelper.available);
    const oldSize = await vm(() => {
        const padding = 'x'.repeat(4096);
        v.chatHistory.push(...Array.from({ length: 1024 }, (_, i) => ({
            id: crypto.randomUUID(), role: i % 2 ? 'assistant' : 'user', content: `Line ${i + 1}`,
            tavernVariables: { index: i + 1, padding }
        })));
        return JSON.stringify(v.chatHistory.map(m => m.tavernVariables || {})).length;
    });
    assert.ok(oldSize > 4000000);
    await authorizeFixture();
    await wait(() => v.tavernHelper.active && !v.tavernHelper.pending);
    await vm(() => {
        traffic.length = 0;
        window.untouched = v.chatHistory[18].tavernVariables;
        v.chatHistory.push({ id: crypto.randomUUID(), role: 'user', content: 'Next' },
            { id: crypto.randomUUID(), role: 'assistant', content: 'Result <TEST>' });
    });
    await readyFrames(1);
    await wait(() => v.chatHistory.at(-1).tavernState?.chat.received === 1026);
    await frame.locator('#write').click();
    await wait(() => v.chatHistory.at(-1).tavernVariables?.updated && v.chatHistory[17].tavernVariables.first === 'Introduction');
    assert.equal(await vm(() => untouched === v.chatHistory[18].tavernVariables), true);
    const metrics = await vm(() => traffic);
    const updates = metrics.filter(e => e.type === 'update');
    assert.deepEqual(updates.map(e => [e.from, e.count]), [[1025, 2]]);
    const changed = metrics.find(e => e.type === 'save' && e.floors.length);
    assert.deepEqual(changed.floors, [17, 1026]);
    assert.deepEqual(metrics.find(e => e.type === 'sync').floors, [17, 1026]);
    assert.ok(metrics.every(e => e.bytes < 8192), JSON.stringify(metrics));
    await wait(async () => (await RPHubStorage.getScopedStoredValue('chat', v.currentCharacter.uuid))?.at(-1)?.tavernVariables?.updated);
    await boot();
    await readyFrames(1);
    assert.equal(await vm(() => v.chatHistory[17].tavernVariables.first), 'Introduction');
    assert.equal(await vm(() => v.chatHistory[18].tavernVariables.padding.length), 4096);
    assert.equal(await vm(() => v.chatHistory.at(-1).tavernVariables.updated), true);
    assert.equal(await vm(() => v.tavernHelper.diagnostics.length), 0);
    console.log(`OK 1027 floors, ${oldSize} variable chars, tail ${updates[0].bytes} bytes, two-floor save ${changed.bytes} bytes, reload`);
}

let approved = false;
page.on('console', event => { if (event.text() === 'approved-reply:true') approved = true; });
async function checkNotices() {
    const trigger = settings.getByRole('button', { name: '来源与许可' });
    const dialog = page.getByRole('dialog', { name: '来源与许可' });
    const text = dialog.locator('pre');
    const close = dialog.getByRole('button', { name: '关闭' });
    const expected = readFileSync(join(webRoot, 'assets/tavern-helper/ENHANCED-NOTICES.txt'), 'utf8');
    await page.locator('.entry-transition').waitFor({ state: 'hidden' });
    await trigger.click({ trial: true });
    const scroll = () => page.locator('.settings-view').evaluate(el => el.scrollTop);
    const before = await scroll();
    await trigger.click();
    await text.filter({ hasText: 'JS-Slash-Runner' }).waitFor();
    assert.ok((await text.textContent()).replace(/\r\n/g, '\n') === expected.replace(/\r\n/g, '\n'));
    assert.ok(await text.evaluate(el => {
        el.scrollTop = el.scrollHeight;
        return el.scrollTop > 0 && el.scrollWidth <= el.clientWidth + 1;
    }));
    await close.click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await scroll(), before);
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
    await trigger.click();
    assert.equal(await text.evaluate(el => el.scrollTop), 0);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    if (!process.env.LOCAL_FILE) {
        await page.route('**/ENHANCED-NOTICES.txt', route => route.fulfill({ status: 404 }), { times: 1 });
        await trigger.click();
        await dialog.getByText(/无法读取许可/).waitFor();
        await page.mouse.click(5, 5);
        await dialog.waitFor({ state: 'hidden' });
    }
    assert.equal(page.url(), appUrl);
    assert.equal(page.context().pages().length, 1);
    assert.deepEqual(await vm(() => [v.currentView, v.tavernHelper.installed, v.tavernHelper.pack.current]), ['settings', false, null]);
    console.log('OK', width, 'notices, close after scroll, reopen, Escape, settings preserved');
}
async function checkHelperShortcut() {
    await load(card, 0);
    await hintButton('安装助手').waitFor();
    assert.ok(await helperHint.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
    assert.equal(await vm(() => v.tavernHelper.installed), false);
    assert.deepEqual(downloads, []);
    await hintButton('关闭酒馆助手提示').click();
    await helperHint.waitFor({ state: 'hidden' });
    await vm(() => v.currentView = 'characters');
    await vm(() => v.selectCharacter(0));
    await vm(() => RPHubStorage.setStoredValue('tavern_panels_old_version', 'obsolete'));
    if (process.env.SHORTCUT_ONLY) {
        await page.getByTitle('全屏聊天').click();
        await wait(() => v.isChatFullscreen && document.fullscreenElement);
    }
    await hintButton('酒馆助手设置').click();
    assert.ok(await vm(() => !v.isChatFullscreen && !document.fullscreenElement));
    assert.ok(await settings.evaluate(el => el === document.activeElement && el.getBoundingClientRect().top < innerHeight));
    await checkNotices();
    await settings.getByRole('button', { name: '返回聊天' }).click();
    await hintButton('安装助手').click();
    await hintButton('全局启用').waitFor();
    assert.equal(await vm(() => v.tavernHelper.enabled), false);
    await hintButton('全局启用').click();
    await wait(() => v.tavernHelper.enabled);
    assert.equal(await vm(() => RPHubStorage.getStoredValue('tavern_panels_old_version')), undefined);
    assert.equal(await page.locator('.tavern-frame').count(), 0);
    await hintButton('酒馆助手设置').click();
    await extensions.locator('summary').click();
    await extension('opening').locator('label').click();
    assert.equal(await extension('opening').locator('input').isChecked(), false);
    await settings.getByRole('button', { name: '返回聊天' }).click();
    rejectDialog = true;
    await expectRisk(() => hintButton('授权此卡').click(), card.name);
    assert.equal(await vm(() => v.tavernHelper.authorized), false);
    assert.equal(await page.locator('.tavern-frame').count(), 0);
    rejectDialog = false;
    await expectRisk(() => hintButton('授权此卡').click(), card.name);
    await points(2);
    await helperHint.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.tavern-frame:not([hidden])').count(), 0);
    console.log('OK', width, 'helper shortcut on import, dismiss, reopen, settings, install, enable, decline and grant');
}
async function checkHelperReply() {
    const content = [
        '**抵达** <span style="color:teal">海边</span> `<b>示例</b>`',
        '<details open><summary>行程</summary>',
        '<table><tr><th>时间</th><td>清晨</td></tr></table>',
        '</details>',
        '```html', '<div style="border:1px dashed pink">**天气**：晴</div>', '```',
        '`image###inline, example###`',
        '~~~js', 'image###code, example###', '~~~',
        '<UpdateVariable>image###hidden, example###</UpdateVariable>',
        '<img src="https://example.org/untrusted.png"><div class="generated-image-card" data-image-tag="fake">正文</div>',
        'image###sea, blue_sky###', '', '返程', '', 'image###road, "red & gold"###'
    ].join('\n');
    let prompt;
    const reply = route => {
        prompt = route.request().postDataJSON().messages;
        return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' },
            json: { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] } });
    };
    const jobs = [];
    const images = route => {
        const request = route.request();
        const headers = { 'Access-Control-Allow-Origin': '*' };
        if (request.method() === 'POST') {
            jobs.push(request.postDataJSON());
            return route.fulfill({ headers, json: { id: `img${jobs.length}`, status: 'queued' } });
        }
        const path = new URL(request.url()).pathname;
        if (path.endsWith('/content')) return route.fulfill({ headers, contentType: 'image/png',
            body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') });
        return route.fulfill({ headers, json: { id: path.split('/').at(-1), status: 'done' } });
    };
    await page.route('**/v1/chat/completions', reply);
    await page.route('**/api/jobs**', images);
    await vm(() => {
        v.imageProviderKeys['sta1n-nai'] = 'test-only';
        v.setAutoImageGen(true);
        v.userInput = '下一站';
        return v.sendMessage();
    });
    await wait(() => !v.isGenerating && v.tavernHelper.active && !v.tavernHelper.pending);
    assert.ok(prompt.some(m => m.content.includes('<auto_image_gen>')));
    const body = page.locator('[data-chat-index="4"] .message-content-wrapper > .markdown-body');
    const cards = body.locator('.generated-image-card');
    assert.equal(await cards.count(), 2);
    assert.deepEqual(await body.locator('strong, span[style*="teal"], summary, th, td').allTextContents(),
        ['抵达', '海边', '行程', '时间', '清晨', '天气']);
    assert.equal(await body.locator('details[open], div[style*="dashed"]').count(), 2);
    assert.deepEqual(await body.locator('code').allTextContents().then(a => a.map(t => t.trim())),
        ['<b>示例</b>', 'image###inline, example###', 'image###code, example###']);
    assert.equal(await body.locator('iframe, script, img[src*="example.org"]').count(), 0);
    assert.ok(await body.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await wait(() => v.chatHistory.at(-1).generatedImages?.filter(img => img?.status === 'done').length === 2);
    await wait(() => [...document.querySelectorAll('.generated-image-card img')].every(img => img.naturalWidth === 1));
    assert.deepEqual(jobs.map(job => job.tag), ['sea, blue_sky', 'road, "red & gold"']);
    assert.equal(await vm(() => v.chatHistory.at(-1).content), content);
    assert.ok(await vm(() => !JSON.stringify(v.chatHistory).includes('test-only')));
    await cards.first().getByRole('button', { name: '重新生成图片' }).click();
    await wait(() => v.chatHistory.at(-1).generatedImages?.[0]?.id === 'img3');
    assert.equal(await vm(() => v.chatHistory.at(-1).content), content.replace('sea, blue_sky', 'blue_sky, sea'));
    assert.equal(jobs[2].nocache, '1');
    await vm(() => {
        v.isGenerating = true;
        v.chatHistory.push({ id: crypto.randomUUID(), role: 'assistant', content: '<b>黄昏</b>\nimage###lake, sun' });
    });
    const stream = page.locator('[data-chat-index="5"] .markdown-body');
    assert.equal(await stream.locator('b').innerText(), '黄昏');
    assert.equal(await stream.locator('.generated-image-card').count(), 0);
    await vm(() => { v.chatHistory.at(-1).content += 'set###'; });
    await stream.locator('.generated-image-card').waitFor();
    await vm(() => { v.chatHistory.at(-1).content += '\n\n**晚安**'; });
    await wait(() => v.chatHistory.at(-1).generatedImages?.[0]?.status === 'done');
    await vm(() => { v.isGenerating = false; });
    await stream.locator('[data-image-job-state="done"]').waitFor();
    assert.equal(await stream.locator('strong').innerText(), '晚安');
    assert.deepEqual(jobs.slice(3).map(job => job.tag), ['lake, sunset']);
    await vm(() => { v.setAutoImageGen(false); v.imageProviderKeys['sta1n-nai'] = ''; });
    await vm(() => v.editMessage(4));
    await vm(() => v.cancelEditMessage(4));
    await cards.nth(1).locator('img').waitFor();
    assert.equal(await cards.first().getAttribute('data-image-job-id'), 'img3');
    const saved = await vm(() => v.chatHistory[4].generatedImages[0]);
    await vm(() => { v.chatHistory[4].generatedImages[0] = null; });
    await body.locator('[data-image-job-id="img2"]').waitFor();
    assert.equal(await cards.count(), 1);
    assert.equal(jobs.length, 4);
    // A mounted helper panel hides the first image. The second still owns slot 1.
    const panelReply = '<PICK>image###first, panel###</PICK>\nimage###{{user}}, beach###';
    await page.evaluate(content => {
        v.chatHistory.push({ id: crypto.randomUUID(), role: 'assistant', content, generatedImages: [
            { tag: 'first, panel', id: 'old1', status: 'done' },
            { tag: 'Tester, beach', id: 'old2', status: 'done' }
        ] });
    }, panelReply);
    await readyFrames(1);
    const visible = page.locator('[data-chat-index="6"] .generated-image-card');
    await wait(() => !document.querySelector('[data-chat-index="6"] [data-image-job-id="old1"]'));
    assert.equal(await visible.count(), 1);
    assert.equal(await visible.getAttribute('data-image-job-id'), 'old2');
    const picture = await visible.boundingBox();
    assert.ok(picture.width >= 160 && picture.width <= width, `Unexpected picture width: ${picture.width}`);
    await page.evaluate(saved => {
        v.chatHistory[4].generatedImages[0] = saved;
        v.imageProviderKeys['sta1n-nai'] = 'test-only';
        v.setAutoImageGen(true);
    }, saved);
    const reroll = visible.getByRole('button', { name: '重新生成图片' });
    await reroll.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await reroll.click();
    await wait(() => v.chatHistory.at(-1).generatedImages[1]?.id === 'img5');
    assert.equal(await vm(() => v.chatHistory.at(-1).content), panelReply.replace('{{user}}, beach', 'beach, {{user}}'));
    await vm(() => v.chatHistory.push({ id: crypto.randomUUID(), role: 'assistant',
        content: '`<code>`\n\nimage###pier, dawn###' }));
    await wait(() => v.chatHistory.at(-1).generatedImages?.[0]?.status === 'done');
    assert.deepEqual(jobs.slice(4).map(job => job.tag), ['beach, Tester', 'pier, dawn']);
    assert.doesNotMatch(await vm(() => v.renderMarkdown('极其', 'assistant')), /极其/);
    await vm(() => { v.setAutoImageGen(false); v.imageProviderKeys['sta1n-nai'] = ''; });
    await page.unroute('**/v1/chat/completions', reply);
    await page.unroute('**/api/jobs**', images);
    console.log('OK', width, 'helper HTML, image prompts, jobs, reroll, saved images and protected text');
}
async function checkMarkdown() {
    const opening = '## 夜晚\n\n**你好**，*旅行者*。';
    const mixed = '**之前** `<b>`\n<div style="border:1px dashed pink"><b>便签</b><br>\n**明日见**</div>\n*之后*';
    const reply = ['**继续**，~~昨天~~ `code` [M3]', '', '> 引用', '', '- 列表', '',
        '| 时间 | 地点 |', '| --- | --- |', '| 今天 | 门口 |', '',
        '```js', 'const example = "' + 'x'.repeat(120) + '";', '```',
        '', '[链接](https://example.org/)', '![插图](https://example.org/illustration.png)',
        '<script>void 0</script><button>hidden</button>',
        '<UpdateVariable>hidden</UpdateVariable><StatusPlaceHolderImpl/>'].join('\n');
    const network = [];
    const record = request => { if (request.url().startsWith('https://example.org/')) network.push(request.url()); };
    page.on('request', record);
    const bubble = i => page.locator(`[data-chat-index="${i}"] .message-content-wrapper > .markdown-body`);
    const checkOpening = async () => {
        assert.deepEqual(await bubble(0).locator('h2, strong, em').allTextContents(), ['夜晚', '你好', '旅行者']);
        assert.equal(await vm(() => v.chatHistory[0].content), opening);
    };
    await load({ name: 'Plain Markdown', first_mes: opening }, await vm(() => v.characters.length));
    await checkOpening();
    await load({ name: 'Helper Markdown', first_mes: opening, alternate_greetings: [mixed],
        extensions: { tavern_helper: { scripts: [{ enabled: true, content: listener }] },
            regex_scripts: [{ placement: [2], findRegex: '<PICK>(.*?)</PICK>',
                replaceString: '<body><div>$1</div><script>void 0</script></body>' }] }
    }, await vm(() => v.characters.length));
    await checkOpening();
    await page.getByLabel('选择初始开场白').first().selectOption('1');
    assert.deepEqual(await bubble(0).locator('strong, code, .helper-static-html b, em').allTextContents(),
        ['之前', '<b>', '便签', '明日见', '之后']);
    assert.equal(await bubble(0).locator('[style*="dashed"]').count(), 1);
    assert.equal(await bubble(0).locator('[style*="dashed"] br').count(), 1);
    await page.evaluate(content => {
        v.isGenerating = true;
        v.chatHistory.push({ id: crypto.randomUUID(), role: 'user', isSelf: true, content: '**出发**' },
            { id: crypto.randomUUID(), role: 'assistant', content });
    }, reply.slice(0, reply.indexOf('~~')));
    assert.equal(await bubble(2).locator('strong').innerText(), '继续');
    await page.evaluate(content => { v.chatHistory.at(-1).content = content; v.isGenerating = false; }, reply);
    const checkReply = async () => {
        assert.deepEqual(await bubble(1).locator('strong').allTextContents(), ['出发']);
        const body = bubble(2);
        assert.deepEqual(await body.locator('strong, del, p code, blockquote p, li, th, a').allTextContents(),
            ['继续', '昨天', 'code', '引用', '列表', '时间', '地点', '链接']);
        assert.equal(await body.locator('.memory-cite[data-memory-nos="3"]').count(), 1);
        assert.equal(await body.locator('img, iframe, script, style').count(), 0);
        assert.equal(await body.locator('a').getAttribute('href'), 'https://example.org/');
        assert.equal(await body.locator('a').getAttribute('rel'), 'noopener noreferrer');
        assert.doesNotMatch(await body.innerText(), /hidden|UpdateVariable|StatusPlaceHolderImpl/);
        assert.ok(await body.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        assert.ok(await body.locator('pre').evaluate(el => el.scrollWidth > el.clientWidth));
        assert.deepEqual(await vm(() => v.chatHistory.map(m => m.content)), [mixed, '**出发**', reply]);
    };
    await checkReply();
    await vm(() => v.editMessage(2));
    assert.equal(await page.locator('[data-chat-index="2"] textarea').inputValue(), reply);
    await vm(() => v.cancelEditMessage(2));
    await vm(async () => { await v.tavernHelper.install(); await v.tavernHelper.toggle(); });
    await authorizeFixture();
    await wait(() => v.tavernHelper.active && !v.tavernHelper.pending);
    await checkReply();
    if (process.env.MARKDOWN_SCREEN) {
        await bubble(2).evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await page.screenshot({ path: process.env.MARKDOWN_SCREEN, animations: 'disabled' });
    }
    await checkHelperReply();
    page.off('request', record);
    assert.deepEqual(network, []);
    await vm(() => v.tavernHelper.uninstall());
    console.log('OK', width, 'Markdown, mixed opening, user/assistant, code scroll, citations, helper off/on and raw text');
}
async function checkAnkoButton() {
    const dice = page.getByRole('button', { name: '安科', exact: true });
    const panel = page.getByRole('dialog', { name: '安科骰表' });
    const toggle = page.getByLabel('显示安科骰子按钮');
    const change = async enabled => {
        await vm(() => v.currentView = 'settings');
        assert.equal(await toggle.isChecked(), !enabled);
        await page.getByText('显示安科骰子按钮', { exact: true }).click();
        assert.equal(await toggle.isChecked(), enabled);
        // The settings save is debounced. Check the committed value before reloading.
        await page.evaluate(async value => {
            const deadline = performance.now() + 5000;
            while ((await RPHubStorage.getStoredValue('settings'))?.showAnkoButton !== value) {
                if (performance.now() > deadline) throw Error('Dice preference was not saved');
                await new Promise(resolve => setTimeout(resolve, 50));
            }
        }, enabled);
        await boot();
        await vm(() => { v.currentView = 'chat'; v.showAutoImageGenModal = false; });
        assert.equal(await vm(() => v.settings.showAnkoButton), enabled);
        assert.equal(await dice.count(), Number(enabled));
        assert.equal(await panel.count(), 0);
    };
    await load({ name: 'Anko', first_mes: '接下来会发生什么？' }, await vm(() => v.characters.length));
    assert.equal(await dice.count(), 0);
    await change(true);
    await dice.click();
    await panel.getByRole('button', { name: '掷骰', exact: true }).click();
    await wait(() => !!v.anko.draft.roll);
    const roll = await vm(() => v.anko.draft.roll);
    await panel.getByRole('button', { name: '按结果续写' }).click();
    await wait(() => !v.isConversationBusy && v.chatHistory.some(m => m.anko));
    await dice.click();
    await panel.waitFor();
    await change(false);
    const record = page.locator('.anko-record');
    assert.ok((await record.innerText()).includes(`1D10 → ${roll}`));
    await record.locator('summary').click();
    assert.equal(await record.locator('div:visible').count(), 4);
    assert.ok(await page.locator('.island-toolbar').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    console.log('OK', width, 'dice hidden by default, toggle, reload, roll and history preserved when hidden');
}
async function checkExisting() {
    await checkHelperShortcut();
    await vm(() => v.currentView = 'settings');
    await extensions.locator('summary').click();
    await extension('opening').locator('label').click();
    await readyFrames(1);
    assert.equal(await vm(() => v.chatHistory[0].tavernVariables.stat_data.level), 3);
    assert.equal(await settings.getByLabel('授权当前角色卡').isChecked(), true);
    assert.ok(await settings.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
    if (process.env.SCREEN) await settings.screenshot({ path: process.env.SCREEN });
    await vm(() => v.currentView = 'chat');
    await frame.locator('#go').click();
    await points(7);
    assert.deepEqual(downloads, ['runtime']);
    assert.equal(await vm(() => v.chatHistory[0].greetingIndex), 1);
    await vm(() => v.currentView = 'settings');
    await expectRisk(() => click('下载并授权外部面板'), panel, statusPanel);
    await wait(() => v.tavernHelper.remote);
    await wait(() => v.tavernHelper.missing.length === 1);
    assert.ok(await vm(() => v.tavernHelper.diagnostics.some(s => s.includes('未下载成功'))));
    await vm(() => v.currentView = 'chat');
    await frame.locator('#pick').click();
    await wait(() => v.userInput === 'choice');
    await vm(() => v.currentView = 'settings');
    await click('重试下载缺失面板（1）');
    await wait(() => !v.tavernHelper.missing.length && v.tavernHelper.active);
    await vm(() => v.currentView = 'chat');
    assert.equal(await status.innerText(), '7');
    await frame.getByText('Draft').click();
    await points(8);
    await status.filter({ hasText: '8' }).waitFor();
    assert.equal(await vm(() => v.userInput), 'choice');
    await vm(() => v.userInput = '');
    await frame.locator('#submit').click();
    await wait(() => v.tavernHelper.awaitingSend && v.userInput === 'test draft');
    await page.getByText('取消请求', { exact: true }).click();
    await frame.locator('#submit[data-cancelled="yes"]').waitFor();
    await frame.locator('#submit').click();
    await wait(() => v.tavernHelper.awaitingSend);
    assert.equal(requests.length, 0);
    assert.deepEqual(downloads, ['runtime', panel, statusPanel, statusPanel]);
    const sandboxed = await page.locator('.tavern-frame').elementHandles();
    assert.equal(sandboxed.length, 3);
    for (const element of sandboxed) {
        assert.equal(await element.getAttribute('sandbox'), 'allow-scripts');
        const f = await element.contentFrame();
        assert.equal(await f.evaluate(() => {
            try { void parent.document; return false; } catch (_) { return !window.settings && !window.SillyTavern.apiKey; }
        }), true);
    }
    await page.locator('button[title="发送"]:visible').first().click();
    await points(10);
    assert.equal(requests.length, 1);
    const prompt = JSON.stringify(requests[0].messages);
    assert.match(prompt, /POINTS=8/);
    assert.match(prompt, /COUNT=8\/8/);
    assert.doesNotMatch(prompt, /LOW_COUNT|BAD_TEMPLATE|<%/);
    assert.ok(await vm(() => v.tavernHelper.diagnostics.some(s => s.includes('模板语法'))));
    assert.equal(await status.innerText(), '10');
    assert.equal(approved, true);
    assert.equal(await vm(() => v.chatHistory.length), 3);
    assert.equal(await vm(() => v.chatHistory.at(-1).tavernState.chat.received), 2);
    assert.equal(await vm(() => v.chatHistory[0].tavernState.chat.received), undefined);
    await vm(() => v.createStoryBranch(0));
    await points(8);
    assert.equal(await vm(() => v.chatHistory.at(-1).tavernState.chat.received), undefined);
    await vm(() => v.switchStoryBranch(v.storyBranches[0].id));
    await points(10);
    await vm(() => v.quickNewSession(0));
    await points(2);
    await vm(() => v.switchStorySession(v.storySessions[0].id));
    await points(10);
    await boot();
    await points(10);
    assert.deepEqual(downloads, ['runtime', panel, statusPanel, statusPanel]);
    await vm(() => v.currentView = 'settings');
    await extensions.locator('summary').click();
    const external = extension('panel:1');
    await readyFrames(1);
    const cachedPanel = () => vm(() => RPHubStorage.getStoredValue(`tavern_panels_${v.currentCharacter.uuid}`));
    const originalCache = await cachedPanel();
    assert.ok(await settings.evaluate(el => [...el.querySelectorAll('.tavern-row')].every(row =>
        row.scrollWidth <= row.clientWidth && row.getBoundingClientRect().right <= innerWidth)));
    failRefresh = true;
    await external.getByTitle('重新下载面板').click();
    await wait(() => !v.tavernHelper.busy && v.toasts.some(t => t.message.includes('保留原有缓存')));
    failRefresh = false;
    assert.equal(await cachedPanel(), originalCache);
    assert.deepEqual(await vm(() => v.tavernHelper.missing), []);
    const beforeRemoval = await vm(() => localStorage.getItem('rphub_tavern_permissions'));
    await vm(async () => {
        RPHubStorage.setWritesPaused(true);
        try { await v.tavernHelper.removePanel(v.tavernHelper.extensions.find(e => e.key === 'panel:1').url); }
        finally { RPHubStorage.setWritesPaused(false); }
    });
    assert.equal(await vm(() => localStorage.getItem('rphub_tavern_permissions')), beforeRemoval);
    assert.equal(await cachedPanel(), originalCache);
    await external.getByTitle('清除面板缓存').click();
    await wait(() => !v.tavernHelper.busy && v.tavernHelper.active && !v.tavernHelper.pending);
    assert.deepEqual(Object.keys(JSON.parse(await cachedPanel())), [panel]);
    assert.deepEqual(await vm(() => v.tavernHelper.missing), []);
    assert.equal(await page.locator('.tavern-frame:not([hidden])').count(), 0);
    rejectDialog = true;
    await external.getByTitle('下载并授权面板').click();
    assert.deepEqual(Object.keys(JSON.parse(await cachedPanel())), [panel]);
    rejectDialog = false;
    await external.getByTitle('下载并授权面板').click();
    await readyFrames(1);
    assert.equal(await cachedPanel(), originalCache);
    assert.deepEqual(downloads.slice(4), [statusPanel, statusPanel]);
    await vm(async () => {
        await RPHubStorage.setStoredValue(`tavern_panels_${v.currentCharacter.uuid}`, 'damaged');
        await v.tavernHelper.restart();
    });
    await points(10);
    assert.equal(await vm(() => v.tavernHelper.missing.length), 2);
    assert.match(await vm(() => v.tavernHelper.status), /缓存已失效/);
    assert.equal(await page.locator('.tavern-frame:not([hidden])').count(), 0);
    assert.equal(downloads.length, 6);
    await click('重试下载缺失面板（2）');
    await readyFrames(1);
    assert.equal(await cachedPanel(), originalCache);
    await external.locator('label').click();
    await points(10);
    assert.equal(await page.locator('.tavern-frame:not([hidden])').count(), 0);
    assert.equal(await vm(() => v.currentCharacter.regexScripts[1].enabled), true);
    // Simulate an upgrade with cached third-party panels and a disabled extension.
    await vm(() => {
        const key = 'rphub_tavern_permissions';
        const prefs = JSON.parse(localStorage.getItem(key));
        delete prefs.grants[v.currentCharacter.uuid].riskVersion;
        localStorage.setItem(key, JSON.stringify(prefs));
    });
    await boot();
    await wait(() => v.tavernHelper.available && v.tavernHelper.enabled);
    assert.match(await vm(() => v.tavernHelper.status), /需重新授权/);
    assert.equal(await page.locator('.tavern-frame').count(), 0);
    assert.equal(await vm(() => v.chatHistory.at(-1).tavernVariables.stat_data.points), 10);
    await vm(() => v.currentView = 'settings');
    rejectDialog = true;
    await expectRisk(() => grantToggle.click(), '此前缓存');
    assert.equal(await vm(() => v.tavernHelper.authorized), false);
    assert.equal(await page.locator('.tavern-frame').count(), 0);
    assert.equal(await cachedPanel(), originalCache);
    rejectDialog = false;
    const previousDownloads = downloads.length;
    await expectRisk(() => grantToggle.click(), '此前缓存');
    await points(10);
    assert.equal(await vm(() => v.tavernHelper.remote), true);
    assert.equal(await page.locator('.tavern-frame:not([hidden])').count(), 0);
    await boot();
    await points(10);
    assert.equal(downloads.length, previousDownloads);
    assert.equal(await cachedPanel(), originalCache);
    assert.equal(await vm(() => v.tavernHelper.extensions.find(e => e.key === 'panel:1').on), false);
    console.log('OK old grants paused, cancellation, renewed consent, retained panel settings and offline cache');
    await vm(() => v.tavernHelper.toggleExtension('panel:1'));
    await readyFrames(1);
    await vm(() => v.tavernHelper.toggleExtension('script:3'));
    await points(10);
    const hasListener = async () => (await page.locator('iframe[title="酒馆助手运行时"]').elementHandle())
        .contentFrame().then(f => f.evaluate(() => SillyTavern.eventSource.listeners(tavern_events.MESSAGE_RECEIVED).length > 0));
    assert.equal(await hasListener(), false);
    await vm(() => v.tavernHelper.toggleExtension('script:3'));
    await points(10);
    assert.equal(await hasListener(), true);
    await vm(() => v.tavernHelper.toggleExtension('mvu'));
    await points(10);
    assert.doesNotMatch(await vm(() => v.tavernHelper.status), /MVU/);
    const coreFrame = await (await page.locator('iframe[title="酒馆助手运行时"]').elementHandle()).contentFrame();
    assert.equal(await coreFrame.evaluate(() => typeof window.Mvu), 'undefined');
    await vm(() => v.tavernHelper.toggleExtension('mvu'));
    await points(10);
    await vm(() => v.tavernHelper.toggle());
    assert.equal(await page.locator('.tavern-frame').count(), 0);
    await vm(() => v.tavernHelper.toggle());
    await points(10);
    await load({ ...card, name: 'Another' }, 1);
    assert.equal(await vm(() => v.tavernHelper.authorized), false);
    assert.equal(await page.locator('.tavern-frame').count(), 0);
    await wait(() => v.tavernHelper.available);
    await vm(() => v.tavernHelper.toggleExtension('mvu'));
    await vm(() => v.tavernHelper.authorize());
    await wait(() => v.tavernHelper.active);
    assert.equal(await vm(() => v.chatHistory[0].tavernVariables?.stat_data), undefined);
    await vm(() => v.tavernHelper.toggleExtension('mvu'));
    await points(2);
    await readyFrames(1);
    const another = await vm(() => v.currentCharacter.uuid);
    await vm(() => v.tavernHelper.downloadPanel(v.tavernHelper.extensions.find(e => e.url).url));
    await points(2);
    assert.equal(await vm(() => v.tavernHelper.remote), true);
    assert.deepEqual(Object.keys(JSON.parse(await cachedPanel())), [panel]);
    await readyFrames(1);
    await vm(() => v.selectCharacter(0));
    await points(10);
    await vm(() => v.currentView = 'settings');
    const records = settings.locator('#tavern-authorizations');
    await records.locator('summary').click();
    assert.equal(await records.locator('.tavern-row').count(), 2);
    await records.getByLabel('撤销授权 Another').click();
    await wait(() => !v.tavernHelper.busy && v.tavernHelper.authorizedCards.length === 1);
    assert.equal(await page.evaluate(uuid => RPHubStorage.getStoredValue(`tavern_panels_${uuid}`), another), undefined);
    assert.equal(await cachedPanel(), originalCache);
    await points(10);
    await vm(() => v.currentView = 'chat');
    console.log('OK extension preferences, refresh fallback, per-card downloads and revocation');
    await vm(async () => {
        v.editMessage(2);
        v.chatHistory[2].editMessageContent = "Edited\n<UpdateVariable>\n_.add('points', 3);\n</UpdateVariable>";
        await v.saveEditMessage(2);
    });
    await points(11);
    await vm(() => { v.regenerateMessage(2); v.handleConfirm(); });
    await points(10);
    assert.equal(requests.length, 2);
    assert.match(JSON.stringify(requests[1].messages), /POINTS=8/);
    const replyId = await vm(() => v.chatHistory.at(-1).id);
    await vm(() => { v.regenerateMessage(2); v.handleConfirm(); });
    await wait(id => v.chatHistory[2]?.id !== id && v.chatHistory[2]?.tavernState?.chat?.received === 2, replyId);
    await points(10);
    assert.equal(requests.length, 3);
    await vm(() => { v.deleteMessage(1); v.handleConfirm(); });
    await wait(() => v.chatHistory.length === 1);
    await points(8);
    assert.equal(await vm(() => v.chatHistory[0].tavernState.chat.received), undefined);
    await vm(() => v.tavernHelper.toggleRemote());
    await wait(() => !v.tavernHelper.remote);
    await vm(() => v.currentCharacter.extensions.tavern_helper.scripts[2].content += '\n// updated');
    await wait(() => !v.tavernHelper.authorized && v.tavernHelper.available);
    assert.equal(await page.locator('.tavern-frame').count(), 0);
    await vm(() => v.tavernHelper.authorize());
    await points(8);
    await vm(() => v.tavernHelper.authorize());
    assert.equal(await page.locator('.tavern-frame').count(), 0);
    await load(captureCard, 2);
    await wait(() => v.tavernHelper.available);
    await vm(() => v.tavernHelper.authorize());
    assert.equal(await frame.locator('button').textContent(), captureText);
    assert.equal(await frame.locator('button b').count(), 0);
    assert.equal(await frame.locator('button').getAttribute('onclick'), null);
    await frame.locator('button').click();
    await wait(text => v.userInput === text, captureText);
    await wait(() => ![...document.querySelectorAll('.markdown-body')].some(el => el.textContent.includes('Chapter one')));
    await vm(() => v.switchGreeting(1));
    await wait(() => v.tavernHelper.diagnostics.some(s => s.includes('捕获位置')));
    assert.equal(await vm(() => v.userInput), '');
    assert.equal(await page.locator('.tavern-frame:not([hidden])').count(), 0);
    assert.ok(await vm(() => [...document.querySelectorAll('.markdown-body')].some(el => el.textContent.includes('Keep original'))));
    await checkLongChat(3);
    // Optional local samples default to data only. Trusted panel checks are
    // explicitly opt-in, and use neutral messages instead of original scenes.
    if (process.argv.length > 2) {
        global.window = { RPHubBuiltinContent: {} };
        await import('../../assets/js/core-utils.js');
        await import('../../assets/js/tavern-templates.js');
        const utils = window.RPHubCardUtils;
        let nextIndex = 4;
        for (const [idx, file] of process.argv.slice(2).entries()) {
            const { data } = utils.parsePngCharacterData(readFileSync(file));
            const parsed = utils.parseImportedCharacterCard(data);
            assert.ok(utils.hasHelperScripts(parsed));
            const books = parsed.worldInfoEntries.filter(e => /\[initvar\]/i.test(e.comment))
                .map(({ content }) => ({ comment: '[initvar]', enabled: false, content }));
            const texts = utils.playableGreetings(parsed).map((text, i) => {
                const init = text.match(/<initvar>[\s\S]*?<\/initvar>/i)?.[0] || '';
                assert.doesNotMatch(init, /<script|<html|<body|```html/i);
                return `Test ${i}\n${init}`;
            });
            const schemaScript = parsed.extensions.tavern_helper.scripts.find(s => s.enabled && s.content.includes('registerMvuSchema'));
            const scripts = [{ enabled: true, content: mvu }];
            if (trustedPanels && schemaScript) scripts.push(schemaScript);
            await load({
                name: `Fixture ${idx}`, first_mes: texts[0], alternate_greetings: texts.slice(1),
                character_book: { entries: books },
                extensions: { tavern_helper: { scripts } }
            }, nextIndex++);
            await wait(() => v.tavernHelper.available);
            await authorizeFixture();
            if (!enhancedCards) await vm(() => v.tavernHelper.toggleCompat());
            await wait(() => v.tavernHelper.compat);
            for (let i = 0; i < texts.length; i++) {
                if (i) await vm(() => v.switchGreeting(1));
                await wait(i => v.tavernHelper.active && v.chatHistory[0].greetingIndex === i &&
                    Object.keys(v.chatHistory[0].tavernVariables?.stat_data || {}).length > 0, i);
                assert.equal(await page.locator('.tavern-frame:not([hidden])').count(), 0);
                const floor = await vm(() => v.chatHistory[0].tavernVariables);
                for (const entry of parsed.worldInfoEntries.filter(e => e.enabled && e.content.includes('<%'))) {
                    const rendered = window.RPHubTavernTemplates.render(entry.content, { floor, state: {} });
                    assert.ok(!rendered.includes('<%') && rendered.trim().length > 0 && rendered.length < entry.content.length);
                }
            }
            console.log(`Fixture ${idx}: ${books.length} init book entries, ${texts.length} openings initialized`);
            if (!trustedPanels) continue;
            const rules = parsed.regexScripts.filter(r => !r.disabled && r.replaceString.includes('<script'));
            const urls = rules.map(r => r.replaceString.match(/\.load\(['"]([^'"]+)['"]\)/)?.[1]).filter(Boolean);
            const remoteCard = urls.length > 0;
            if (remoteCard) {
                for (const raw of urls) {
                    const url = new URL(raw);
                    assert.ok(['https://cdn.jsdelivr.net', 'https://testingcf.jsdelivr.net'].includes(url.origin));
                    fixtureUrls.add(url.href);
                }
            }
            const menuScript = parsed.first_mes.match(/<script>[\s\S]*?<\/script>/)?.[0];
            const menu = `<body><div id="confirm-modal"><div id="target-info"></div></div>
                <button onclick="askConfirmation('Demo',1);executeJump()">Start</button>${menuScript}</body>`;
            const choices = ['A', 'B', 'C', 'D'].map(letter => `Choice ${letter}`);
            const narrative = '<LILY_STORY>Test</LILY_STORY>' + choices.map((text, i) =>
                `<LILY_OPTION_${i + 1}>${text}</LILY_OPTION_${i + 1}>`).join('') + '<StatusPlaceHolderImpl/>';
            const options = '<option>\n' + choices.map((text, i) => `${'ABCD'[i]}. ${text}`).join('\n') + '\n</option>';
            await load({
                name: `Panel ${idx}`, first_mes: remoteCard ? 'Introduction' : menu,
                alternate_greetings: remoteCard ? ['Form\n【【】】', options] : [narrative],
                character_book: { entries: [
                    { comment: '[initvar]', enabled: false, content: 'example: 1' },
                    { comment: 'profile', enabled: true, constant: true, content: 'PROFILE={{format_message_variable::stat_data}}' }
                ] },
                extensions: { tavern_helper: { scripts: remoteCard ? scripts : scripts.slice(0, 1) }, regex_scripts: rules }
            }, nextIndex++);
            await wait(() => v.tavernHelper.available);
            await authorizeFixture();
            if (!enhancedCards) await vm(() => v.tavernHelper.toggleCompat());
            await wait(() => v.tavernHelper.active && v.tavernHelper.compat);
            assert.equal(await vm(() => v.userInput), '');
            if (!remoteCard) {
                await frame.getByText('Start').click();
                await wait(() => v.chatHistory[0].greetingIndex === 1 && v.tavernHelper.active);
                await readyFrames(2);
                await frame.locator('.action-btn').nth(1).click();
                await wait(() => v.userInput === 'Choice B');
                await frame.locator('.action-btn').nth(2).click();
                await wait(() => v.userInput === 'Choice C');
                const money = page.frameLocator('.tavern-frame:not([hidden])').last().locator('#mc-money');
                await money.filter({ hasText: '0' }).waitFor({ state: 'attached' });
                assert.equal(await frame.locator('.action-btn').count(), 4);
                console.log(`Fixture ${idx}: original menu script, four capture buttons and inline status mounted`);
            } else {
                assert.equal(await page.locator('.tavern-frame:not([hidden])').count(), 0);
                await vm(() => v.tavernHelper.toggleRemote());
                await wait(() => v.tavernHelper.active && v.tavernHelper.remote);
                assert.equal(await vm(() => v.tavernHelper.missing.length), 0);
                await vm(() => v.switchGreeting(1));
                await readyFrames(1);
                await frame.locator('input[type=text]').fill('Test Person');
                await frame.locator('select').first().selectOption({ index: 1 });
                await frame.locator('textarea').first().fill('Test Profile');
                await frame.locator('button').nth(-3).click();
                await wait(() => v.tavernHelper.awaitingSend && v.userInput.includes('Test Person'));
                await wait(() => JSON.stringify(v.chatHistory[0].tavernVariables.stat_data).includes('Test Profile'));
                assert.equal(requests.length, 3);
                await page.locator('button[title="发送"]:visible').first().click();
                await wait(() => !v.isGenerating && v.chatHistory.length === 3 &&
                    JSON.stringify(v.chatHistory.at(-1)?.tavernVariables?.stat_data || {}).includes('Test Profile'));
                assert.equal(requests.length, 4);
                assert.ok(requests.at(-1).messages.some(m => /PROFILE=\{[^\n]*Test Profile/.test(m.content)));
                await frame.locator('.gothic-root').waitFor();
                assert.equal(await frame.locator('#app').evaluate(el => el.childElementCount > 0), true);
                await vm(() => v.quickNewSession(v.currentCharacterIndex));
                await wait(() => v.tavernHelper.active && v.chatHistory.length === 1 && v.chatHistory[0].greetingIndex === 0);
                await vm(() => v.switchGreeting(2));
                await frame.locator('.option-card').nth(3).waitFor();
                assert.equal(await frame.locator('.option-card').count(), 4);
                await frame.locator('.option-card').nth(1).click();
                await wait(() => v.userInput.includes('Choice B'));
                await vm(() => v.userInput = 'Manual draft');
                await frame.locator('.option-card').nth(0).click();
                await wait(() => v.toasts.some(t => t.message.includes('保留原有草稿')));
                assert.equal(await vm(() => v.userInput), 'Manual draft');
                await vm(() => { v.userInput = ''; });
                assert.equal(requests.length, 4);
                console.log(`Fixture ${idx}: original form, profile retained after confirmed reply, four remote choices, status mounted`);
            }
            assert.deepEqual(await vm(() => v.tavernHelper.diagnostics), []);
        }
    }
}
async function checkGreeting(file) {
    assert.ok(file, 'Pass a PNG with a styled second greeting');
    await vm(() => v.showAddCharacterMenu = true);
    await page.locator('input[accept*=".png,.json"]').setInputFiles(resolve(file));
    await wait(() => v.currentCharacter && v.switchingCharacterIndex === -1 && v.tavernHelper.available);
    await vm(() => v.showAutoImageGenModal = false);
    const select = page.getByLabel('选择初始开场白').first();
    await select.selectOption('1');
    await wait(() => v.chatHistory[0]?.greetingIndex === 1);
    const message = page.locator('.markdown-body:visible').first();
    async function checkNote(phase) {
        const rendered = await message.evaluate(el => {
            const note = [...el.querySelectorAll('div')].find(node => getComputedStyle(node).borderTopStyle === 'dashed');
            return {
                rawTags: /<(?:div|br|font|span|UpdateVariable|initvar|StatusPlaceHolderImpl)\b/i.test(el.textContent),
                background: note && getComputedStyle(note).backgroundColor,
                bold: !!note?.querySelector('b'),
                fits: !!note && note.offsetWidth <= el.clientWidth && el.scrollWidth <= el.clientWidth + 1,
                activeElements: el.querySelectorAll('script,style,iframe,object,img,form').length,
                handlers: [...el.querySelectorAll('*')].some(node => [...node.attributes].some(a => /^on/i.test(a.name)))
            };
        });
        console.log(phase, width, rendered);
        assert.deepEqual(rendered, { rawTags:false, background:'rgb(255, 240, 245)', bold:true,
            fits:true, activeElements:0, handlers:false });
    }
    await checkNote('Native');
    assert.equal(await page.locator('.tavern-frame').count(), 0);
    if (process.env.RPHUB_GREETING_SCREEN) {
        const note = message.locator('div[style*="dashed"]').first();
        await note.evaluate(el => el.scrollIntoView({ block:'center', behavior:'instant' }));
        await note.screenshot({ path: process.env.RPHUB_GREETING_SCREEN, animations:'disabled' });
    }
    if (trustedPanels) {
        await vm(async () => { await v.tavernHelper.install(); await v.tavernHelper.toggle(); });
        await authorizeFixture();
        await readyFrames(1);
        await checkNote('Authorized');
        const world = await vm(() => v.chatHistory[0].tavernVariables?.stat_data?.世界);
        assert.ok(world?.日期 && world?.时间);
        for (const [key, value] of [['date', world.日期], ['time', world.时间]]) {
            assert.deepEqual(await frame.locator(`.val-${key}`).allTextContents(), [value, value]);
        }
        for (const name of ['sakura', 'tsukina']) {
            await frame.locator(`.panel-${name}`).click();
            await frame.locator(`.container.active-${name}`).waitFor();
        }
        assert.ok(await frame.locator('body').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        assert.deepEqual(await vm(() => v.tavernHelper.diagnostics), []);
        console.log('OK: two status panels, date/time from the selected opening, no extra requests');
    }
    assert.equal(requests.length, 0);
    assert.deepEqual(errors, []);
}
try {
    await boot();
    if (process.env.MODELS_ONLY) {
        const { checkModels } = await import('./model-check.mjs');
        await checkModels({ page, vm, wait, load, attachApp, width });
        assert.deepEqual(errors, []);
    } else if (process.env.CHAT_ONLY) {
        await checkMarkdown();
        await checkAnkoButton();
        assert.deepEqual(errors, []);
    } else if (process.env.SHORTCUT_ONLY) {
        await checkHelperShortcut();
        await load({ name: 'Plain', first_mes: '<div>Static</div>' }, 1);
        assert.equal(await helperHint.count(), 0);
        await vm(() => v.selectCharacter(0));
        await points(2);
        assert.equal(await helperHint.count(), 0);
        await vm(() => v.tavernHelper.chooseMode('native'));
        await hintButton('前往设置').click();
        assert.equal(await vm(() => v.tavernHelper.mode), 'native');
        await settings.getByRole('button', { name: '返回聊天' }).click();
        await vm(() => v.currentView = 'settings');
        assert.equal(await settings.getByRole('button', { name: '返回聊天' }).count(), 0);
        assert.deepEqual(errors, []);
    } else if (process.env.NOTICES_ONLY) {
        await vm(() => v.currentView = 'settings');
        await checkNotices();
        assert.deepEqual(errors, []);
    } else if (process.env.RPHUB_EXACT_GREETING === '1') {
        await checkGreeting(process.argv[2]);
    } else if (process.env.SESSIONS_ONLY) {
        await checkSessions({ page, vm, wait, boot, load, requests });
        assert.deepEqual(errors, []);
    } else if (process.env.ENHANCED_ONLY) {
        await checkEnhanced({ page, vm, wait, boot, load, readyFrames, requests, downloads, width, expectRisk,
            reject: value => { rejectDialog = value; } });
        assert.deepEqual(errors, []);
    } else {
        if (process.env.COMPAT_ONLY) {
            await vm(async () => { await v.tavernHelper.install(); await v.tavernHelper.toggle(); });
        } else await checkExisting();
        await checkCompat({ page, vm, wait, boot, load, readyFrames, requests, expectRisk,
            index: await vm(() => v.characters.length), reject: value => { rejectDialog = value; } });
        if (!await vm(() => v.tavernHelper.authorized)) await vm(() => v.tavernHelper.authorize());
        await wait(() => v.tavernHelper.active);
        await vm(() => RPHubStorage.setStoredValue('tavern_package', 'invalid'));
        await boot();
        await wait(() => v.tavernHelper.status.includes('不可用'));
        assert.equal(await page.locator('.tavern-frame').count(), 0);
        await vm(() => v.tavernHelper.uninstall());
        assert.equal(await vm(async () => !!await RPHubStorage.getStoredValue('tavern_package')), false);
        assert.equal(await vm(async () => (await RPHubStorage.readStorageKeys(RPHubStorage.getMainDb()))
            .some(key => RPHubStorage.getStorageLogicalKey(key).startsWith('tavern_panels_'))), false);
        assert.deepEqual(errors, []);
        console.log('OK', width, 'opt-in, permissions, sandbox, Zod, MVU, draft, prompt, session, reload, revoke');
        if (!process.env.COMPAT_ONLY) {
            await checkSessions({ page, vm, wait, boot, load, requests });
            await checkMarkdown();
            await checkAnkoButton();
            assert.deepEqual(errors, []);
        }
    }
} catch (error) {
    for (const f of page.frames().slice(1)) console.error(f.url(), await f.evaluate(() => ({
        scripts: [...document.scripts].map(s => [s.type, s.textContent.length]), state: document.readyState,
        helper: typeof TavernHelper, chat: window.SillyTavern?.chat.length,
        variables: window.SillyTavern?.chat[0]?.variables?.[0]?.stat_data?.points
    })).catch(() => null));
    console.error(await vm(() => [window.v?.userInput?.length, window.v?.tavernHelper?.status, window.v?.tavernHelper?.diagnostics, window.v?.chatHistory?.slice(-5).map(
        m => [m.role, m.tavernVariables?.stat_data?.points]), window.v?.toasts?.map(t => t.message)]));
    throw error;
} finally { await browser.close(); }
