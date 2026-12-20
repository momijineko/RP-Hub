import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const [engine, model] = process.argv.slice(2);
if (!engine || !model) throw Error('Usage: node enhanced/check-local.mjs <llama-server> <instruct.gguf>');
const directory = new URL('../dist/delivery/', import.meta.url);
const catalog = JSON.parse(await readFile(new URL('tavern-runtime/catalog.json', directory)));
const probe = createServer();
await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
const { port } = probe.address();
await new Promise(resolve => probe.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const server = spawn(engine, ['--offline', '--no-ui', '--host', '127.0.0.1', '--port', String(port),
    '-m', model, '-a', 'local-test', '-c', '8192', '-np', '1', '-n', '64', '-t', '4'], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'pipe']
});
let log = '', browser;
server.stderr.on('data', bytes => { log = (log + bytes).slice(-800); });
const stopped = new Promise(resolve => server.once('close', resolve));
server.on('error', error => { log = error.message; });
try {
    const deadline = Date.now() + 60000;
    while (true) {
        if (server.exitCode !== null || Date.now() > deadline) throw Error(`Model did not start: ${log}`);
        const response = await fetch(origin + '/health', { signal: AbortSignal.timeout(2000) }).catch(() => null);
        if (response?.ok) break;
        await delay(200);
    }
    browser = await chromium.launch({ channel: process.env.CHANNEL || 'chrome' });
    const page = await browser.newPage();
    const errors = [], requests = [];
    page.on('dialog', dialog => dialog.accept());
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => {
        if (request.url().startsWith(origin)) console.error(request.method(), request.failure()?.errorText);
    });
    page.setDefaultTimeout(45000);
    await page.route('**/*', route => {
        const request = route.request(), url = new URL(request.url());
        if (url.protocol === 'file:') return route.continue();
        if (url.origin !== origin || !['/v1/models', '/v1/chat/completions'].includes(url.pathname)) return route.abort();
        if (request.method() === 'POST') requests.push(request.postDataJSON());
        return route.continue();
    });
    await page.addInitScript(() => {
        if (self === top) localStorage.setItem('roleplay_hub_update_id:momijineko', '99999');
    });
    const boot = async () => {
        await page.goto(new URL('web/index.html', directory).href);
        await page.waitForFunction(() => window.v = document.querySelector('#app')?.__vue_app__?._container?._vnode?.component?.proxy);
        await page.waitForFunction(() => v.showUserSetupModal || v.currentCharacter);
        await page.evaluate(origin => {
            v.showUserSetupModal = false;
            v.user.name = 'Tester';
            v.showAutoImageGenModal = false;
            v.memorySettings.enabled = false;
            v.settings.apiProviderId = 'custom';
            Object.assign(v.settings, { replyAssistEnabled:false, apiUrl:origin + '/v1', apiKey:'local-test',
                model:'local-test', stream:false, temperature:0 });
            v.currentView = 'chat';
        }, origin);
    };
    await boot();
    await page.evaluate(async () => {
        v.currentView = 'settings';
        await v.tavernHelper.install();
        await v.tavernHelper.toggle();
    });
    await page.locator('#tavern-package input[type=file]').setInputFiles(
        fileURLToPath(new URL('tavern-runtime/' + catalog.file, directory)));
    await page.waitForFunction(() => v.tavernHelper.pack.current && !v.tavernHelper.busy);
    await page.evaluate(async () => {
        await v.tavernHelper.pack.toggle();
        v.currentView = 'chat';
        v.showAddCharacterMenu = true;
    });
    const data = { name:'Guide', first_mes:'UNUSED_FIRST_25', alternate_greetings:['MAP_OPENING_37'],
        extensions:{ tavern_helper:{ scripts:[{ enabled:true, content:`
            injectPrompts([{ id:'test', content:'GUIDE_NOTE_51' }]);
            eventOn(tavern_events.MESSAGE_RECEIVED,id => updateVariablesWith(
                state => ({...state, replies:(state.replies || 0) + 1, latest:id})));` }] } } };
    await page.locator('input[accept*=".png,.json"]').setInputFiles({
        name:'neutral.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify({ data }))
    });
    await page.waitForFunction(() => v.tavernHelper.available && v.switchingCharacterIndex === -1);
    await page.evaluate(() => v.showAutoImageGenModal = false);
    await page.getByLabel('选择初始开场白').first().selectOption('1');
    await page.waitForFunction(() => v.chatHistory[0]?.greetingIndex === 1);
    await page.evaluate(async () => {
        await v.tavernHelper.chooseMode('enhanced');
        await v.tavernHelper.authorize();
    });
    const ready = () => page.waitForFunction(() => v.tavernHelper.active && !v.tavernHelper.pending);
    const history = () => page.evaluate(() => v.chatHistory.map(m => [m.role, m.content, m.tavernState?.chat?.replies]));
    const prompts = ['What is 2 plus 3? Answer in one short sentence.', 'Now add 2 to the previous result. Reply briefly.'];
    const replies = [];
    for (const [i, question] of prompts.entries()) {
        await ready();
        await page.evaluate(text => v.userInput = text, question);
        const [response] = await Promise.all([
            page.waitForResponse(r => r.url() === origin + '/v1/chat/completions' && r.request().method() === 'POST'),
            page.locator('button[title="发送"]:visible').first().click({ timeout:5000 })
        ]).catch(async error => {
            console.error('Local requests:', requests.length, log, await page.evaluate(() =>
                [v.isGenerating, v.chatHistory.length, v.toasts.map(t => t.message), v.chatHistory.at(-1)?.responseError]));
            throw error;
        });
        assert.equal(response.status(), 200);
        const body = await response.json();
        const answer = body.choices[0].message.content.trim();
        assert.ok(answer && body.usage.completion_tokens > 0);
        await page.waitForFunction(n => !v.isGenerating && v.chatHistory.at(-1)?.tavernState?.chat?.latest === 2 * n, i + 1);
        const rows = await history();
        assert.equal(rows.length, 3 + i * 2);
        assert.equal(rows.at(-1)[1].trim(), answer);
        assert.equal(rows.at(-1)[2], i + 1);
        assert.equal(requests.length, i + 1);
        const context = requests[i].messages.map(m => m.content).join('\n');
        for (const marker of [data.alternate_greetings[0], 'GUIDE_NOTE_51', ...prompts.slice(0, i + 1)]) {
            assert.equal(context.split(marker).length, 2, marker);
        }
        assert.ok(!context.includes(data.first_mes));
        if (i) assert.ok(context.includes(replies[0]));
        replies.push(answer);
        console.log('OK live turn', i + 1, body.usage, 'stored response characters', answer.length);
        await page.waitForFunction(async n => (await RPHubStorage.getScopedStoredValue('chat', v.currentCharacter.uuid))
            ?.at(-1)?.tavernState?.chat?.replies === n, i + 1);
        await boot();
        await ready();
        assert.deepEqual(await history(), rows);
    }
    const previous = await history();
    await page.evaluate(() => v.quickNewSession(0));
    await ready();
    assert.deepEqual(await history(), [['assistant', data.first_mes, undefined]]);
    await page.evaluate(() => v.switchStorySession(v.storySessions[0].id));
    await ready();
    assert.deepEqual(await history(), previous);
    assert.deepEqual(errors, []);
    assert.equal(requests.length, 2);
    console.log('OK live model: greeting and injection once, persistence, scoped variables and sessions');
} finally {
    server.kill();
    await Promise.all([stopped, browser?.close()]);
}
