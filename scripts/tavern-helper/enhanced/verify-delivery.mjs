import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, extname } from 'node:path';
import { unzipSync } from 'fflate';
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const directory = fileURLToPath(new URL('../dist/delivery/', import.meta.url));
const load = path => readFile(join(directory, path));
for (const line of String(await load('SHA256SUMS.txt')).trim().split('\n')) {
    const [expected, file] = line.split('  ');
    assert.equal(createHash('sha256').update(await load(file)).digest('hex'), expected);
}
const files = unzipSync(await load('RP-Hub-web.zip'));
// The web kit uses SVG icons and JavaScript manifests, never local card or chat fixtures.
for (const path of Object.keys(files)) {
    assert.doesNotMatch(path, /(?:^|\/)(?:\.upstream|node_modules)\/|\.(?:rptavern|png|jpe?g|jsonl?)$/i);
}
const meta = JSON.parse(await load('tavern-runtime/catalog.json'));
assert.deepEqual((await readdir(join(directory, 'tavern-runtime'))).filter(n => n.endsWith('.rptavern')), [meta.file]);
const file = 'tavern-runtime/' + meta.file;
files[file] = await load(file);
files['tavern-runtime/catalog.json'] = await load('tavern-runtime/catalog.json');
files['tavern-runtime/NOTICES.txt'] = await load('tavern-runtime/NOTICES.txt');
const kit = unzipSync(await load('RP-Hub-offline-kit.zip'));
assert.deepEqual(Object.keys(kit).sort(), Object.keys(files).sort());
for (const [path, bytes] of Object.entries(files)) {
    assert.ok(Buffer.from(kit[path]).equals(bytes), `Offline kit differs: ${path}`);
    if (!path.startsWith('tavern-runtime/')) {
        assert.ok((await load('web/' + path)).equals(bytes), `Unpacked web differs: ${path}`);
    }
}
const types = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.svg':'image/svg+xml',
    '.json':'application/json', '.png':'image/png' };
let downloads = 0;
const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname.slice(1);
    if (!Object.hasOwn(files, path)) return res.writeHead(404).end();
    if (path === file) downloads++;
    res.writeHead(200, { 'Content-Type':types[extname(path)] || 'application/octet-stream' });
    res.end(files[path]);
});
const browser = await chromium.launch({ channel:process.env.CHANNEL || 'chrome' });
async function checkStaticNote(root, color) {
    const note = root.locator('.helper-static-html div[style*="dashed"]').first();
    await note.waitFor();
    assert.ok(await note.locator('b').count());
    assert.deepEqual(await note.evaluate(el => [
        getComputedStyle(el).position, getComputedStyle(el).backgroundColor,
        el.offsetWidth <= el.parentElement.clientWidth,
        el.closest('.helper-static-html').scrollWidth <= el.closest('.helper-static-html').clientWidth + 1
    ]), ['static', color, true, true]);
    assert.equal(await root.locator('script, iframe, img, [onclick], [src], [href], [style*="url("]').count(), 0);
    assert.doesNotMatch(await root.innerText(), /Hidden|StatusPlaceHolderImpl|<div/);
}

async function checkEditors(page, input, real) {
    const color = real ? 'rgb(255, 240, 245)' : 'rgb(255, 192, 203)';
    const editor = page.locator('.greeting-editor:visible');
    const select = editor.getByLabel('选择开场白');
    const text = editor.getByLabel('开场白正文');
    const preview = editor.getByRole('button', { name:'静态预览' });
    await page.evaluate(() => {
        v.showAutoImageGenModal = false;
        v.editCharacter(v.currentCharacterIndex);
        v.editorTab = 'first_mes';
    });
    await select.selectOption('1');
    const original = await text.inputValue();
    const draft = original + '<div style="background:url(https://preview.invalid/bg)">Draft</div>'
        + '<img src="https://preview.invalid/image"><script>throw Error("No preview scripts")</script>';
    await text.fill(draft);
    await preview.click();
    const region = editor.getByRole('region', { name:'开场白预览' });
    await checkStaticNote(region, color);
    await select.selectOption('0');
    assert.equal(await region.locator('div[style*="dashed"]').count(), 0);
    await select.selectOption('1');
    await checkStaticNote(region, color);
    await editor.getByRole('button', { name:'返回编辑' }).click();
    assert.ok(await text.inputValue() === draft, 'Draft changed when leaving preview');
    await page.evaluate(() => v.closeCharacterEditor());
    assert.ok(await page.evaluate(value => v.currentCharacter.alternate_greetings[0].replace(/\r\n?/g, '\n') === value, original));

    await page.goto(new URL('character/index.html', page.url()).href);
    await page.locator('input[accept*=".png,.json"]').setInputFiles(input);
    const openWorkshopPreview = async () => {
        await editor.locator('option[value="1"]').waitFor({ state:'attached' });
        await select.selectOption('1');
        assert.ok(await text.inputValue() === original, 'Workshop opening differs from the chat editor');
        await preview.click();
        const modal = page.locator('dialog.modal-open');
        const frame = modal.locator('iframe[title="开场白预览"]');
        assert.equal(await frame.getAttribute('sandbox'), '');
        await checkStaticNote(frame.contentFrame().locator('body'), color);
        await modal.locator('.btn-circle').click();
        assert.equal(await select.inputValue(), '1');
    };
    await openWorkshopPreview();
    await page.waitForFunction(async () => !!await localforage.getItem('ai_chargen_characters'));
    await page.reload();
    await openWorkshopPreview();
    console.log(`OK ${real ? 'PNG' : 'JSON'}: editor draft, safe note, workshop import and reload`);
}

try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    for (const offline of [false, true]) {
        const context = await browser.newContext({ offline, viewport: { width: offline ? 390 : 1366, height: 860 } });
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        page.on('dialog', d => d.accept());
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.hostname === 'preview.invalid') errors.push('Preview requested an external resource');
            if (url.protocol === 'file:' || (!offline && url.origin === origin)) return route.continue();
            return route.abort();
        });
        const ready = async () => {
            await page.waitForFunction(() => window.v = document.querySelector('#app')?.__vue_app__?._container?._vnode?.component?.proxy);
            await page.waitForFunction(() => v.showUserSetupModal || v.user.name === 'Test');
            await page.evaluate(() => {
                v.showUserSetupModal = false;
                v.showAutoImageGenModal = false;
                v.user.name = 'Test';
                v.currentView = 'settings';
            });
        };
        await page.addInitScript(() => { if (self === top) localStorage.setItem('roleplay_hub_update_id:momijineko', '99999'); });
        await page.goto(offline ? pathToFileURL(join(directory, 'web/index.html')).href : origin + '/index.html');
        await ready();
        assert.equal(downloads, offline ? 1 : 0);
        await page.getByRole('button', { name:'安装酒馆助手', exact:true }).click();
        await page.waitForFunction(() => v.tavernHelper.installed);
        const pkg = page.locator('#tavern-package');
        if (offline) await pkg.locator('input[type=file]').setInputFiles(join(directory, file));
        else await pkg.getByRole('button', { name:'下载安装增强包' }).click();
        await page.waitForFunction(() => !v.tavernHelper.busy && !!v.tavernHelper.pack.current);
        assert.equal(await page.evaluate(() => v.tavernHelper.pack.current.sha256), meta.sha256);
        assert.equal(downloads, 1);
        await page.reload();
        await ready();
        assert.deepEqual(await page.evaluate(() => [v.tavernHelper.installed, v.tavernHelper.pack.enabled,
            v.tavernHelper.pack.current.sha256]), [true, false, meta.sha256]);
        await page.evaluate(async () => {
            await v.tavernHelper.toggle();
            await v.tavernHelper.pack.toggle();
            v.currentView = 'chat';
            v.showAddCharacterMenu = true;
        });
        const opening = `Message<br><div style="width:300px;border:2px dashed pink;background-color:pink;position:fixed">
            <p><b>Note</b><span onclick="void 0">Test</span></p>
            </div><initvar>Hidden</initvar><StatusPlaceHolderImpl/>`;
        const data = { name:'Runtime test', first_mes:'Welcome', alternate_greetings:[opening], extensions:{ tavern_helper:{ scripts:[
            { enabled:true, content:`updateVariablesWith(v => ({ ...v, version:getTavernVersion() }))` }
        ] } } };
        const neutral = {
            name:'neutral.json', mimeType:'application/json', buffer: Buffer.from(JSON.stringify({ data }))
        };
        await page.locator('input[accept*=".png,.json"]').setInputFiles(neutral);
        await page.waitForFunction(() => v.tavernHelper.available && v.switchingCharacterIndex === -1);
        await page.getByLabel('选择初始开场白').first().selectOption('1');
        await page.waitForFunction(() => v.chatHistory[0]?.greetingIndex === 1);
        const checkNote = async () => {
            const message = page.locator('.markdown-body .helper-static-html').first();
            assert.equal(await message.locator('b').innerText(), 'Note');
            assert.equal(await message.locator('[onclick],iframe,script').count(), 0);
            assert.doesNotMatch(await message.innerText(), /Hidden|StatusPlaceHolderImpl|<div/);
            assert.deepEqual(await message.locator('div').first().evaluate(el => [
                getComputedStyle(el).borderTopStyle, getComputedStyle(el).position,
                el.offsetWidth <= el.parentElement.clientWidth
            ]), ['dashed', 'static', true]);
            assert.equal(await page.evaluate(() => v.chatHistory[0].content), opening);
        };
        await checkNote();
        await page.evaluate(async () => {
            await v.tavernHelper.chooseMode('enhanced');
            await v.tavernHelper.authorize();
        });
        await page.waitForFunction(version => v.tavernHelper.active && v.chatHistory[0].tavernState?.chat?.version === version, meta.tavern);
        await checkNote();
        await page.reload();
        await ready();
        await page.evaluate(() => v.currentView = 'chat');
        await page.waitForFunction(() => v.tavernHelper.active && v.chatHistory[0]?.greetingIndex === 1);
        await checkNote();
        const sample = process.env.RPHUB_SAMPLE_PNG;
        if (sample && offline) {
            await page.evaluate(async () => {
                await v.tavernHelper.toggle();
                v.showAddCharacterMenu = true;
            });
            await page.locator('input[accept*=".png,.json"]').setInputFiles(sample);
            await page.waitForFunction(() => v.currentCharacter.name !== 'Runtime test' && v.switchingCharacterIndex === -1);
            await checkEditors(page, sample, true);
        } else await checkEditors(page, neutral, false);
        assert.deepEqual(errors, []);
        console.log(`OK ${offline ? 'offline file import' : 'HTTP download from ZIP assets'}, reload and card startup`);
        await context.close();
    }
} finally {
    server.close();
    await browser.close();
}
