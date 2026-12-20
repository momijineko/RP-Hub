import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { checkUpdates } from './check-updates.mjs';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const dependency = 'https://cdn.jsdelivr.net/gh/example/test@1.0.0/dist/index.js';
const card = {
    name: 'STscript', first_mes: 'Welcome <GO>', alternate_greetings: ['Other <GO>'],
    character_book: { entries: [
        { id: 5, comment: 'Book', constant: true, content: 'Original' },
        { id: 6, comment: 'Loop', constant: true,
            content: `EJS:<% for(let i=0;i<3;i++){ %><%= getvar('x') + i %><% } %>:<%- getvar('literal') %>` }
    ] },
    extensions: {
        tavern_helper: { scripts: [{ enabled: true, content: `
            if (window.getTavernVersion) {
                window.sessionStarts = (window.sessionStarts || 0) + 1;
                eventOn(tavern_events.MESSAGE_RECEIVED, id => updateVariablesWith(v => ({ ...v, latest:id })));
                injectPrompts([{id:'test',content:'ENHANCED_MARKER'}]);
            }` }, { enabled: true, content: `import { flag } from '${dependency}'; window.dependency = flag;` }] },
        regex_scripts: [
            { placement: [2], findRegex: '<GO>', replaceString: `<body><button id="start">Go</button>
                <script>document.querySelector('#start').onclick=async ()=>{
                    await triggerSlash('/pass hello | /send {{pipe}}');
                }</script><button id="setinput">Set input</button><script>
                    document.querySelector('#setinput').onclick=async ()=>triggerSlash('/setinput slash choice')
                </script><button id="parentinput">Parent input</button><script>
                    document.querySelector('#parentinput').onclick=()=>window.parent.$('#send_textarea').val('parent choice').trigger('input')
                </script></body>` },
            { placement: [2], findRegex: 'alpha', replaceString: 'beta', markdownOnly: true }
        ]
    }
};
export async function checkEnhanced({ page, vm, load, boot, wait, readyFrames, requests, downloads, width, reject, expectRisk }) {
    const meta = JSON.parse(await readFile(join(dist, 'catalog.json')));
    const file = join(dist, meta.file);
    const body = await readFile(file);
    const pkg = page.locator('#tavern-package');
    const button = name => pkg.getByRole('button', { name, exact: true });
    const toggle = pkg.locator('label');
    const mode = name => page.locator('.tavern-modes').getByRole('button', { name });
    const ready = () => wait(() => v.tavernHelper.active && !v.tavernHelper.pending);
    const inside = async fn => (await (await page.locator('iframe[title="酒馆助手运行时"]').elementHandle()).contentFrame()).evaluate(fn);
    const status = () => vm(() => v.tavernHelper.pack.current?.sha256);
    const noFrames = () => wait(() => !document.querySelector('.tavern-frame') && !v.tavernHelper.active);
    const idle = () => wait(() => !v.tavernHelper.busy);
    const archive = JSON.parse(gunzipSync(body));
    const nextVersion = increment => meta.version.replace(/\d+$/, patch => String(Number(patch) + increment));
    let damage = false, fetched = 0, available = meta, candidate = body, bundled = 0;
    page.on('request', request => { if (request.url().includes('/enhanced-payload.js')) bundled++; });
    function publish(version, pkg) {
        const raw = Buffer.from(JSON.stringify(pkg));
        candidate = gzipSync(raw);
        const sha256 = createHash('sha256').update(candidate).digest('hex');
        available = { ...meta, version, sha256, size:candidate.length, unpacked:raw.length,
            file:`rp-tavern-${sha256.slice(0, 12)}.rptavern` };
    }
    let dependencyFetches = 0;
    await page.route(dependency, route => {
        dependencyFetches++;
        return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, contentType:'text/javascript',
            body: 'export const flag = 42;' });
    });
    await page.route(/\/tavern-runtime\/[^/]+$/, route => {
        fetched++;
        return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' },
            body: route.request().url().endsWith('catalog.json') ? JSON.stringify(available) : damage ? body.subarray(20) : candidate });
    });
    const updates = await vm(() => v.tavernHelper.pack.separateUpdates);
    if (page.url().startsWith('http://localhost:43131/')) assert.equal(updates, true);
    await load(card, 0);
    await wait(async () => !!(await RPHubStorage.getScopedStoredValue('chat', v.currentCharacter.uuid))?.length);
    const previousCard = await vm(() => v.currentCharacter.uuid);
    await vm(async () => {
        const sha256 = 'a'.repeat(64);
        const meta = { ...window.RPHubEnhancedPackage, sha256, format: 1, version: '1.0.2',
            file: `rp-tavern-${sha256.slice(0, 12)}.rptavern` };
        await RPHubStorage.setStoredValue('tavern_runtime_' + sha256, new Blob(['obsolete']));
        localStorage.setItem('rphub_tavern_runtime', JSON.stringify({ meta, enabled: true, id: 'old' }));
    });
    await boot();
    assert.deepEqual(await vm(() => [v.tavernHelper.pack.obsolete, v.tavernHelper.pack.enabled,
        v.tavernHelper.pack.current, v.tavernHelper.pack.id]), [true, false, null, undefined]);
    assert.equal(await vm(() => v.currentCharacter.uuid), previousCard);
    assert.equal(await vm(() => v.chatHistory[0].content), card.first_mes);
    await noFrames();
    await vm(() => v.currentView = 'settings');
    assert.deepEqual(downloads, []);
    assert.equal(fetched, 0);
    await vm(async () => { await v.tavernHelper.install(); await v.tavernHelper.toggle(); });
    assert.equal(await mode('增强兼容').isDisabled(), true);
    reject(true);
    await button('安装内置增强包').click();
    await idle();
    reject(false);
    assert.equal(fetched, 0);
    assert.equal(bundled, 0);
    await button('安装内置增强包').click();
    await idle();
    assert.equal(bundled, 1);
    assert.equal(fetched, 0);
    assert.equal(await vm(async () => !!await RPHubStorage.getStoredValue('tavern_runtime_' + 'a'.repeat(64))), false);
    assert.equal(await status(), meta.sha256);
    assert.equal(await vm(() => v.tavernHelper.pack.enabled), false);
    await button('增强包许可').click();
    const notices = page.getByRole('dialog', { name: '增强包许可' });
    await notices.locator('pre').filter({ hasText: 'JS-Slash-Runner' }).waitFor();
    assert.ok(await notices.locator('pre').textContent() === archive.notices);
    await notices.getByRole('button', { name: '关闭' }).click();
    await notices.waitFor({ state: 'hidden' });
    await noFrames();
    const session = await page.context().newCDPSession(page);
    const heap = async () => {
        await session.send('HeapProfiler.collectGarbage');
        return (await session.send('Runtime.getHeapUsage')).usedSize;
    };
    const baseline = await heap();
    await toggle.click();
    await mode('增强兼容').click();
    assert.equal(await vm(() => v.tavernHelper.authorized), false);
    await noFrames();
    await expectRisk(() => vm(() => v.tavernHelper.authorize()), 'STscript', '预设');
    await readyFrames(1);
    await ready();
    assert.equal(await vm(() => v.tavernHelper.enhanced), true);
    assert.equal(dependencyFetches, 0);
    assert.equal(await inside(() => window.dependency), undefined);
    const settings = page.locator('#tavern-extensions');
    await settings.locator('summary').click();
    const download = settings.getByTitle('下载并授权脚本');
    reject(true);
    await expectRisk(() => download.click(), '第三方脚本', dependency, '预设');
    await idle();
    reject(false);
    assert.equal(dependencyFetches, 0);
    await download.click();
    await idle();
    await readyFrames(1);
    assert.equal(dependencyFetches, 1);
    assert.equal(await inside(() => window.dependency), 42);
    const running = await heap();
    assert.deepEqual(await inside(async () => [
        getTavernVersion(), getTavernHelperVersion(), sessionStarts, !!document.querySelector('#tavern_helper[data-v-app]'),
        (await fetch('/version')).status, (await fetch('/api/unknown')).status,
        await triggerSlash('/setvar key=x 2 | /times 3 {: /incvar x :} | /getvar x | /mul {{pipe}} 4'),
        formatAsTavernRegexedString('alpha','ai_output','display'),
        retrieveDisplayedMessage(0).text(), typeof window.generateRaw,
        await triggerSlash('/trigger').then(() => false, () => true)
    ]), [meta.tavern, meta.helper, 1, true, 200, 403, '20', 'beta', 'Welcome <GO>', 'undefined', true]);
    assert.equal(await vm(() => v.chatHistory[0].tavernState.chat.x), 5);
    assert.deepEqual(await inside(async () => {
        const received = [];
        eventOn('local:change', (...values) => received.push(values));
        return [
            await triggerSlash('/event-emit event=local:change data="one two" data=3'), received,
            await triggerSlash('/setvar key=count 0 | /while left=count rule=lt right=3 {: /incvar count :} | /getvar count'),
            await triggerSlash('/let key=f {: n=2 /pow {{var::n}} 2 :} | /:f n=5'),
            await triggerSlash('/messages names=off 0'),
            (await fetch('/version').then(r => r.json())).host
        ];
    }), ['local:change', [['one two', '3']], '3', '25', 'Welcome <GO>', 'RP-Hub']);
    assert.deepEqual(await inside(async () => {
        const created = await createWorldbook('Extra', [{ name:'Intro', content:'EXTRA_BOOK', strategy:{ type:'constant' } }]);
        await rebindCharWorldbooks('current', { primary:'card', additional:['Extra'] });
        await rebindGlobalWorldbooks(['Extra']);
        await rebindChatWorldbook('current', 'Extra');
        const other = await createLorebook('Scratch');
        const removed = await deleteWorldbook('Scratch');
        return [created, other, removed, getChatWorldbookName(), getCharWorldbookNames().additional, getWorldbookNames(),
            getGlobalWorldbookNames(), (await getLorebookEntries('Extra'))[0].content];
    }), [true, true, true, 'Extra', ['Extra'], ['card','Extra'], ['Extra'], 'EXTRA_BOOK']);
    await inside(() => updateVariablesWith(v => ({ ...v, literal:'<%= 12+34 %>' })));
    await wait(() => !!v.chatHistory[0].tavernState.chat.literal);
    assert.deepEqual(await vm(() => v.tavernHelper.diagnostics), []);
    assert.equal(await page.locator('#tavern-helper-settings').evaluate(el => el.scrollWidth <= el.clientWidth), true);
    if (process.env.SCREEN) await page.locator('#tavern-helper-settings').screenshot({ path: process.env.SCREEN });
    await vm(() => v.currentView = 'chat');
    await page.frameLocator('.tavern-frame:not([hidden])').locator('#start').click();
    await wait(() => v.userInput === 'hello');
    assert.equal(requests.length, 0);
    await page.frameLocator('.tavern-frame:not([hidden])').locator('#setinput').click();
    await wait(() => v.userInput === 'slash choice');
    assert.equal(requests.length, 0);
    await page.frameLocator('.tavern-frame:not([hidden])').locator('#parentinput').click();
    await wait(() => v.userInput === 'parent choice');
    assert.equal(requests.length, 0);
    await vm(() => v.userInput = 'hello');
    console.log('OK /setinput and legacy parent textarea only fill the draft');
    await page.locator('button[title="发送"]:visible').first().click();
    await wait(() => v.chatHistory.at(-1)?.tavernState?.chat?.latest === 2);
    assert.equal(JSON.stringify(requests[0].messages).split('ENHANCED_MARKER').length, 2);
    assert.equal(JSON.stringify(requests[0].messages).split('EXTRA_BOOK').length, 2);
    assert.match(JSON.stringify(requests[0].messages), /EJS:567:<%= 12\+34 %>/);
    await inside(() => setLorebookEntries('card', [{ uid:5, content:'Session' }]));
    await wait(() => v.tavernHelper.modifiedBook);
    console.log('OK original entry, version, STscript loop and math, regex, draft, single injection and reply');
    await vm(() => v.currentView = 'settings');
    await toggle.click();
    await noFrames();
    console.log('Chrome JS heap bytes', { baseline, running, stopped:await heap() });
    await toggle.click();
    await ready();
    await mode('原生').click();
    await noFrames();
    await mode('轻量兼容').click();
    await ready();
    assert.equal(await inside(() => typeof window.getTavernVersion), 'undefined');
    assert.equal(await inside(() => getVariables().x), 5);
    await vm(() => v.tavernHelper.toggleCompat());
    await ready();
    const book = () => inside(async () => (await getWorldbook('card'))[0].content);
    assert.equal(await book(), 'Session');
    reject(true);
    await expectRisk(() => mode('增强兼容').click(), '开启增强模式', 'STscript');
    reject(false);
    assert.equal(await vm(() => v.tavernHelper.mode), 'light');
    await mode('增强兼容').click();
    await ready();
    assert.equal(await book(), 'Session');
    const network = fetched;
    await boot();
    await ready();
    assert.equal(fetched, network);
    assert.equal(dependencyFetches, 1);
    assert.equal(await inside(() => window.dependency), 42);
    assert.equal(await inside(() => getTavernVersion()), meta.tavern);
    assert.equal(await inside(() => getChatWorldbookName()), 'Extra');
    await vm(() => v.quickNewSession(0));
    await readyFrames(1);
    assert.equal(await book(), 'Original');
    assert.equal(await vm(() => v.chatHistory[0].tavernBook), undefined);
    assert.deepEqual(await inside(() => getWorldbookNames()), ['card']);
    assert.equal(await inside(() => getVariables().x), undefined);
    await vm(() => v.switchStorySession(v.storySessions[0].id));
    await ready();
    assert.equal(await book(), 'Session');
    await vm(() => v.currentView = 'settings');
    await checkUpdates({ page, vm, wait, boot, inside, ready, noFrames, idle, toggle, mode, pkg, meta, archive, reject });
    assert.equal(await book(), 'Session');
    if (updates) {
        publish(nextVersion(1), { ...archive, code:archive.code + '\n// Corrupt transmission\n' });
        await button('检查更新').click();
        await idle();
        damage = true;
        await vm(() => v.tavernHelper.pack.install());
        await idle();
        damage = false;
        assert.match(await vm(() => v.tavernHelper.pack.error), /保留原包/);
        assert.equal(await status(), meta.sha256);
    } else assert.equal(await button('检查更新').count(), 0);
    await vm(() => v.tavernHelper.restart());
    await ready();
    assert.equal(await book(), 'Session');
    await button('卸载增强包').click();
    await noFrames();
    await idle();
    assert.equal(await status(), undefined);
    const input = pkg.locator('input[type=file]');
    await input.setInputFiles({ name: 'bad.rptavern', mimeType: 'application/gzip', buffer: body.subarray(1) });
    await idle();
    assert.equal(await status(), undefined);
    await input.setInputFiles(file);
    await idle();
    assert.equal(await status(), meta.sha256);
    await toggle.click();
    await noFrames();
    await mode('增强兼容').click();
    await ready();
    assert.equal(await book(), 'Session');
    if (updates) {
        publish(nextVersion(2), { ...archive, code:`addEventListener('message',event=>event.ports[0].postMessage({type:'failure'}));` });
        await button('检查更新').click();
        await button(`更新至 ${available.version}`).click();
        await idle();
        assert.match(await vm(() => v.tavernHelper.pack.error), /自检失败/);
        assert.equal(await status(), meta.sha256);
        assert.equal(await book(), 'Session');
        publish(nextVersion(3), { ...archive, code:archive.code + '\n// Updated fixture\n' });
        await button('检查更新').click();
        await button(`更新至 ${available.version}`).click();
        await idle();
        await noFrames();
        assert.equal(await status(), available.sha256);
        assert.equal(await vm(() => v.tavernHelper.pack.enabled), false);
        await toggle.click();
        await noFrames();
        await mode('增强兼容').click();
        await ready();
    }
    assert.equal(await inside(() => getChatWorldbookName()), 'Extra');
    assert.equal(await book(), 'Session');
    await vm(() => v.currentCharacter.worldInfo.find(e => e.uid === 6).content += '<%= 1 %>');
    await noFrames();
    await wait(() => v.tavernHelper.authorized && !v.tavernHelper.enhanced);
    await mode('增强兼容').click();
    await ready();
    await settings.locator('summary').click();
    await settings.getByTitle('清除脚本缓存').click();
    await idle();
    await ready();
    assert.equal(await inside(() => window.dependency), undefined);
    await vm(() => v.tavernHelper.authorize());
    await noFrames();
    await button('卸载增强包').click();
    await idle();
    assert.equal(await vm(() => v.chatHistory.at(-1).tavernState.chat.x), 5);
    assert.equal(await vm(async () => (await RPHubStorage.readStorageKeys(RPHubStorage.getMainDb()))
        .some(k => k.includes('tavern_runtime_'))), false);
    console.log('OK', width, 'three modes, offline restart, session isolation, rollback, local import, regrant, cleanup');
}
