import { chromium } from 'playwright-core';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { dist } from './sources.mjs';

const catalog = JSON.parse(await readFile(join(dist, 'catalog.json')));
const pkg = JSON.parse(gunzipSync(await readFile(join(dist, catalog.file))));
const browser = await chromium.launch({ channel: process.env.CHANNEL || 'chrome' });
try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }));
    await page.goto('https://localhost/');
    const requests = [];
    page.on('request', request => requests.push(request.url()));
    page.on('console', e => { if (['error', 'warning'].includes(e.type())) console.log(e.text().slice(0, 440)); });
    page.on('pageerror', e => console.error(e.stack?.slice(0, 540)));
    for (const panel of [null, { html: '<body><output></output><script>document.querySelector("output").textContent=getTavernVersion()</script></body>' }]) {
        const state = await page.evaluate(async ({ code, entry, helper, panel }) => {
            const frame = document.createElement('iframe');
            frame.setAttribute('sandbox', 'allow-scripts');
            const { port1, port2 } = new MessageChannel();
            const ready = new Promise(resolve => {
                const messages = [];
                port1.onmessage = ({ data }) => {
                    messages.push(data.type);
                    if (['ready', 'failure'].includes(data.type)) resolve(messages);
                };
                setTimeout(() => resolve(messages), 8000);
            });
            frame.onload = () => frame.contentWindow.postMessage({
                type: 'boot', entry, version: helper, enhanced: true, revision: 1, stateToken: '', name: 'Card', user: 'Tester',
                scripts: [], panel, mvu: false, openings: ['Hello'], opening: 0, canSwipe: true,
                variables: {}, state: {}, book: [], bookVersion: 1, messages: [{ text: 'Hello', role: 'assistant' }],
                compat: { character: {}, prompts: [], description: '', settings: {}, regex: [] }
            }, '*', [port2]);
            frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"
                content="default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'">
                <body><script type="module">${code.replace(/<\/script/gi, '<\\/script')}<\/script>`;
            document.body.replaceChildren(frame);
            return ready;
        }, { code: pkg.code, entry: pkg.entry, helper: pkg.helper, panel });
        console.log(panel ? 'panel' : 'core', state);
        assert.equal(state.at(-1), 'ready');
        const frame = page.frames()[1];
        const result = await frame.evaluate(async () => [
            TavernHelper.getTavernHelperVersion(), getTavernVersion(), (window.RPHubDraftTarget?.document || document)
                .querySelector('#tavern_helper')?.hasAttribute('data-v-app'),
            await triggerSlash('/setvar key=x 3 | /incvar x | /getvar x | /mul {{pipe}} 5'),
            await triggerSlash('/let key=y 2 | /if left={{var::y}} rule=eq right=2 {: /pass yes :}'),
            await triggerSlash('/messages names=off 0'), await triggerSlash('/run {: /add 5 8 :}'),
            retrieveDisplayedMessage(0).text(), document.querySelector('output')?.textContent
        ]);
        console.log(result);
        assert.deepEqual(result, [pkg.helper, pkg.tavern, true, '20', 'yes', 'Hello', '13', 'Hello', panel ? pkg.tavern : undefined]);
        assert.ok(!state.includes('warning'));
    }
    assert.deepEqual(requests, []);
} finally { await browser.close(); }
