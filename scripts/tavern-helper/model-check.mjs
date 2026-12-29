import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';

// Like enhanced/check-local.mjs, use a test-only Responses adapter in a fresh context.
// The gateway is contacted by Node, never configured in the user's installation.
async function checkLive({ page, vm, wait }, model) {
    const base = 'https://fixture.invalid/v1';
    const port = Number(process.env.RPHUB_LIVE_PORT);
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Set RPHUB_LIVE_PORT to the local Responses gateway port');
    const gateway = `http://127.0.0.1:${port}/v1`;
    const calls = [];
    const catalog = await fetch(`${gateway}/models`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    assert.ok(catalog.ok && (await catalog.json()).data.some(item => item.id === model));
    await page.route(`${base}/**`, async route => {
        const request = route.request();
        const headers = { 'access-control-allow-origin': '*' };
        if (request.url() === `${base}/models`) return route.fulfill({ headers, json: { data: [{ id: model }] } });
        if (request.url() !== `${base}/chat/completions` || request.frame() !== page.mainFrame()) return route.abort();
        const body = request.postDataJSON();
        if (body.model !== model || body.reasoning_effort !== 'none' || calls.length >= 2) return route.abort();
        calls.push(body.reasoning_effort);
        const response = await fetch(`${gateway}/responses`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(60000), redirect: 'error',
            body: JSON.stringify({ model, input: body.messages, store: false, stream: false,
                reasoning: { effort: body.reasoning_effort }, max_output_tokens: 1024 })
        });
        const result = await response.json();
        if (!response.ok || result.status !== 'completed') {
            return route.fulfill({ status: 502, headers, json: { error: { message: `Responses ${response.status}: ${result.status}` } } });
        }
        const content = result.output.filter(item => item.type === 'message' && item.role === 'assistant')
            .flatMap(item => item.content).filter(part => part.type === 'output_text').map(part => part.text).join('');
        console.log('Responses', result.model, result.usage.output_tokens, 'output tokens', result.usage.output_tokens_details);
        await route.fulfill({ headers, json: { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] } });
    });
    await page.evaluate(url => {
        v.selectApiProvider(v.customApiProviderOptions[0]);
        v.settings.apiUrl = url;
        v.settings.reasoningEffort = 'high';
        v.settings.showAnkoButton = true;
    }, base);
    await page.getByRole('button', { name: '快捷面板', exact: true }).click();
    await page.getByRole('button', { name: '切换聊天主模型' }).click();
    await page.getByLabel('搜索模型').fill(model);
    await page.getByRole('button', { name: model, exact: true }).click();
    await vm(() => v.anko.generate());
    assert.equal(await vm(() => v.anko.draft.error), '');
    assert.equal(await vm(() => v.anko.ready), true);
    await vm(() => v.requestLatestSuggestions());
    await wait(() => !v.replyAssist.isLoading(v.latestReply));
    assert.equal(await vm(() => v.replyAssist.error(v.latestReply)), undefined);
    assert.equal(await vm(() => v.replyAssist.hasOptions(v.latestReply)), true);
    assert.deepEqual(calls, ['none', 'none']);
    console.log('OK live', model, await vm(() => [v.anko.draft.outcomes.length, v.latestReply.replySuggestions.length]), calls);
}

export async function checkModels({ page, vm, wait, load, attachApp, width }) {
    await load({ name: '列车长', description: '负责引导旅客上车。', first_mes: '列车即将开往海边，你准备好了吗？' }, 0);
    if (process.env.RPHUB_LIVE_MODEL) return checkLive({ page, vm, wait }, process.env.RPHUB_LIVE_MODEL);
    await checkRoutes({ page, vm, wait, attachApp, width });
}

async function checkRoutes({ page, vm, wait, attachApp, width }) {
    const calls = [], lists = [];
    const headers = { 'access-control-allow-origin': '*' };
    const button = name => page.getByRole('button', { name, exact: true });
    const provider = page.getByLabel('模型服务商');
    const capture = async name => {
        if (process.env.MODEL_SCREEN_DIR) await page.screenshot({
            path: join(process.env.MODEL_SCREEN_DIR, `rp-${name}-${width}.png`), animations: 'disabled'
        });
    };
    const main = 'https://sta1n.ai/v1', custom = 'https://custom.invalid/v1', router = 'https://openrouter.ai/api/v1';
    const fixture = [{ id: 'shared' }, { id: 'text-2' }, { id: 'text-3' }, { id: 'embedding-small' },
        { id: 'deepseek-long-model-test-1234567890-abcdefghijklmnopqrstuvwxyz' }];
    const slow = Promise.withResolvers();
    await page.route('**/v1/models', async route => {
        const req = route.request(), base = req.url().slice(0, -7);
        lists.push([base, req.headers().authorization]);
        if (base === router) await slow.promise;
        const id = base === main ? 'base-only' : base === custom ? 'custom-only' : 'router-only';
        await route.fulfill({ headers, json: { data: [...fixture, { id }] } });
    });
    await page.route('**/v1/chat/completions', route => {
        const req = route.request(), body = req.postDataJSON();
        calls.push([req.url().split('/chat/')[0], req.headers().authorization, body.model, body.reasoning_effort]);
        const prompt = body.messages[0].content;
        const content = prompt.includes('安科骰表编辑') ? '{"question":"出发吗？","outcomes":["出发","等候","改道","返程"]}'
            : prompt.includes('为用户生成恰好') ? '{"suggestions":["好","等等","回家"]}' : '下一站到了。';
        return route.fulfill({ headers, json: { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] } });
    });
    await vm(() => {
        Object.assign(v.settings, {
            apiUrl: 'https://sta1n.ai/v1', apiKey: 'main-test', customApiUrl: 'https://custom.invalid/v1',
            model: 'shared', reasoningEffort: 'high', showAnkoButton: true
        });
        Object.assign(v.settings.apiProviderKeys, { custom: 'custom-test', openrouter: 'router-test' });
        v.currentView = 'chat';
    });
    await button('快捷面板').click();
    await button('切换聊天主模型').click();
    await button('base-only').waitFor();
    assert.equal(await button('shared').getAttribute('aria-pressed'), 'true');
    assert.equal(await button('embedding-small').count(), 0);
    assert.equal(await page.getByText(/槽位/).count(), 0);
    await provider.selectOption('openrouter');
    await wait(() => v.selectorCatalog.loading);
    await provider.selectOption('custom');
    await button('custom-only').waitFor();
    slow.resolve();
    await provider.selectOption('openrouter');
    await button('router-only').waitFor();
    await provider.selectOption('custom');
    assert.equal(await button('shared').getAttribute('aria-pressed'), 'false');
    assert.equal(await button('router-only').count(), 0);
    assert.equal(await vm(() => v.filteredModels.length), 5);
    await capture('selector');
    assert.ok(await page.locator('.model-selector-panel').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await page.getByLabel('搜索模型').fill('sha');
    await button('shared').click();
    await vm(() => v.anko.generate());
    await vm(() => v.requestLatestSuggestions());
    assert.deepEqual(await page.locator('.reply-options button').allTextContents(), ['好', '等等', '回家']);
    assert.deepEqual(calls, Array(2).fill([custom, 'Bearer custom-test', 'shared', 'none']));
    assert.deepEqual(lists.slice(0, 3), [[main, 'Bearer main-test'], [router, 'Bearer router-test'], [custom, 'Bearer custom-test']]);
    assert.deepEqual(await vm(() => [v.settings.apiProviderId, v.settings.apiKey, v.settings.chatProviderId]),
        ['sta1n', 'main-test', 'custom']);

    await vm(() => v.currentView = 'settings');
    await button('选择聊天主模型').click();
    await provider.selectOption('deepseek');
    await page.getByText(/请先在设置中配置DeepSeek/).waitFor();
    await button('关闭模型选择').click();
    assert.equal(await vm(() => v.settings.chatProviderId), 'custom');
    await button('选择记忆向量模型').click();
    assert.equal(await provider.count(), 0);
    assert.deepEqual(await vm(() => v.filteredModels.map(item => item.id)), ['embedding-small']);
    await button('embedding-small').click();
    await button('选择安科与回复建议模型').click();
    await provider.selectOption('openrouter');
    await button('router-only').click();
    const effort = page.getByLabel('安科与回复建议模型推理强度');
    assert.equal(await page.getByLabel('聊天主模型推理强度').inputValue(), 'high');
    assert.equal(await effort.inputValue(), 'none');
    await effort.selectOption('low');
    await page.locator('#model-config-model').evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
    await capture('settings');
    assert.ok(await page.locator('.settings-view').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await vm(() => { v.currentView = 'chat'; v.settings.replyAssistEnabled = true; });
    await vm(() => v.requestLatestSuggestions());
    await button('安科').click();
    await page.getByRole('dialog', { name: '安科骰表' }).getByText('换一组', { exact: true }).click();
    await wait(() => !v.anko.draft.loading && v.anko.draft.outcomes[0] === '出发');
    await button('掷骰').click();
    await button('按结果续写').click();
    await wait(() => !v.isConversationBusy && v.latestReply?.generatedBy && v.replyAssist.hasOptions(v.latestReply));
    assert.deepEqual(calls.slice(2), [
        [router, 'Bearer router-test', 'router-only', 'low'],
        [router, 'Bearer router-test', 'router-only', 'low'],
        [custom, 'Bearer custom-test', 'shared', 'high'],
        [router, 'Bearer router-test', 'router-only', 'low']
    ]);
    assert.deepEqual(await vm(() => [v.latestMainTokenUsage.apiUrl, v.tokenUsageHistory[0].type,
        v.latestReply.generatedBy]), [custom, 'reply_assist', { providerId: 'custom', model: 'shared' }]);
    await capture('chat');
    console.log('OK', width, 'provider lists, same ID, cancel, shared assist with none/low, main roll, manual and auto suggestions');
    const download = page.waitForEvent('download');
    await vm(() => v.exportLocalBackup());
    assert.equal(await vm(() => v.backup.error), '');
    const backup = JSON.parse(await readFile(await (await download).path(), 'utf8'));
    assert.deepEqual(backup.config.worldinfo_settings, await vm(() => ({ ...v.worldInfoSettings })));
    assert.doesNotMatch(JSON.stringify(backup), /main-test|custom-test|router-test|custom\.invalid/);
    assert.equal(backup.config.settings.assistReasoningEffort, 'low');
    await page.reload();
    await attachApp();
    assert.deepEqual(await vm(() => [v.settings.chatProviderId, v.settings.assistModel, v.settings.assistReasoningEffort]),
        ['custom', 'router-only', 'low']);
    await vm(() => v.currentView = 'generator');
    const workshop = page.frameLocator('iframe[src*="character/index.html"]').getByRole('button', { name: '选择角色工坊模型' });
    await workshop.filter({ hasText: 'shared' }).click();
    await provider.selectOption('sta1n');
    await button('base-only').click();
    await workshop.filter({ hasText: 'base-only' }).waitFor();
    assert.equal(await vm(() => v.settings.model), 'shared');
    await vm(() => { v.settings.apiProviderKeys.custom = ''; });
    await workshop.click();
    await provider.selectOption('custom');
    await button('custom-only').click();
    await workshop.filter({ hasText: 'custom-only' }).waitFor();
    assert.deepEqual(lists.at(-1), [custom, undefined]);
    const input = page.frameLocator('iframe[src*="character/index.html"]').locator('.workshop-input-panel textarea');
    await input.fill('列车长');
    const [request] = await Promise.all([page.waitForRequest(`${custom}/chat/completions`), input.press('Enter')]);
    assert.equal(request.headers().authorization, undefined);
    assert.equal(request.postDataJSON().model, 'custom-only');
    await vm(() => { v.settings.apiProviderKeys.custom = 'custom-test'; });
    await workshop.click();
    await button('跟随聊天主模型').click();
    await workshop.filter({ hasText: 'shared' }).waitFor();
    console.log('OK', width, 'workshop temporary choice and follow');
    await vm(() => v.currentView = 'settings');
    await button('选择安科与回复建议模型').click();
    await button('跟随聊天主模型').click();
    await vm(() => v.requestLatestSuggestions());
    assert.deepEqual(calls.at(-1), [custom, 'Bearer custom-test', 'shared', 'low']);
    await checkToolContinuation({ page, vm, wait, custom, main });
    await checkBackups({ page, vm, wait, attachApp, backup, width });
}

async function checkToolContinuation({ page, vm, wait, custom, main }) {
    const requests = [];
    const answer = async route => {
        const req = route.request();
        const { model, reasoning_effort, messages } = req.postDataJSON();
        requests.push([req.url(), req.headers().authorization, model, reasoning_effort,
            messages.some(m => m.content?.includes('ORIGINAL_PRESET'))]);
        const useTool = requests.length === 1;
        if (useTool) await vm(() => {
            Object.assign(v.settings, { chatProviderId: 'sta1n', model: 'gemini-next', reasoningEffort: 'low', preventTruncation: true });
            v.presets.find(p => p.name === 'RouteTest').content = 'NEXT_PRESET';
        });
        const message = useTool ? { role: 'assistant', content: '', tool_calls: [{
            id: 'roll', type: 'function', function: { name: 'tool_random', arguments: '{"min":1,"max":6}' }
        }] } : { role: 'assistant', content: '已抵达。' };
        await route.fulfill({ headers: { 'access-control-allow-origin': '*' },
            json: { choices: [{ message, finish_reason: useTool ? 'tool_calls' : 'stop' }] } });
    };
    await page.route('**/v1/chat/completions', answer);
    await vm(() => {
        v.currentView = 'chat';
        v.settings.replyAssistEnabled = false;
        v.activeTools.find(tool => tool.type === 'random_number').enabled = true;
        v.presets.push({ name: 'RouteTest', enabled: true, role: 'system', content: 'ORIGINAL_PRESET' });
        v.userInput = '出发';
        return v.sendMessage();
    });
    await wait(() => !v.isConversationBusy);
    assert.deepEqual(requests, Array(2).fill([`${custom}/chat/completions`, 'Bearer custom-test', 'shared', 'high', true]));
    await vm(() => {
        v.settings.preventTruncation = false;
        v.userInput = '下一站';
        return v.sendMessage();
    });
    assert.deepEqual(requests.at(-1), [`${main}/chat/completions`, 'Bearer main-test', 'gemini-next', 'low', false]);
    await page.unroute('**/v1/chat/completions', answer);
    console.log('OK tool continuation keeps provider, model, effort and presets; next turn switches');
}

async function checkBackups({ page, vm, wait, attachApp, backup, width }) {
    const confirm = async () => {
        await Promise.all([page.waitForEvent('domcontentloaded'), page.getByText('确认导入', { exact: true }).click()]);
        await attachApp();
    };
    const restoreSettings = async settings => {
        await vm(() => v.openBackup('local'));
        await page.getByLabel('选择本地备份').setInputFiles({
            name: 'settings.json', mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify({ ...backup, items: [], config: { ...backup.config, settings } }))
        });
        await page.getByText(/用备份替换个人资料/).click();
        await confirm();
    };
    const legacy = { qualityModel: '', balancedModel: 'old-b', fastModel: 'old-f', reasoningEffort: 'xhigh' };
    await restoreSettings({ ...legacy, model: 'old-f' });
    assert.deepEqual(await vm(() => [v.settings.model, v.settings.chatProviderId, v.settings.reasoningEffort,
        v.settings.assistReasoningEffort]), ['old-f', 'sta1n', 'max', 'none']);
    await restoreSettings(legacy);
    assert.equal(await vm(() => v.settings.model), 'old-b');
    await restoreSettings(backup.config.settings);
    const selection = () => vm(() => [v.settings.model, v.settings.chatProviderId, v.settings.apiProviderId,
        v.settings.apiKey, v.settings.assistProviderId, v.settings.assistModel, v.settings.assistReasoningEffort]);
    const expected = ['shared', 'custom', 'sta1n', 'main-test', 'openrouter', 'router-only', 'low'];
    assert.deepEqual(await selection(), expected);

    // Original /v1/backup manifest: a card plus chat and branches blobs, without global settings.
    const pieces = new Map();
    const piece = value => {
        const bytes = Buffer.from(JSON.stringify(value));
        const hash = createHash('sha256').update(bytes).digest('hex');
        pieces.set(hash, bytes);
        return { hash, size: bytes.length };
    };
    const card = { uuid: 'original-card', name: '原版导入', first_mes: '原版开场白' };
    const entries = [
        { name: 'chat', id: card.uuid, ...piece([{ role: 'assistant', content: '主线聊天' }]) },
        { name: 'chat', id: `${card.uuid}__branch__other`, ...piece([{ role: 'assistant', content: '分支聊天' }]) },
        { name: 'branches', id: card.uuid, ...piece({ version: 1, activeBranchId: 'other',
            branches: [{ id: 'main', name: '主线' }, { id: 'other', name: '分支' }] }) }
    ];
    let manifest = { characters: [{ uuid: card.uuid, name: card.name, ...piece(card), entries }] };
    if (process.env.RPHUB_UPSTREAM_REF) {
        manifest = await runOriginalUploader(page, card, entries, pieces);
    }
    await page.route('**/v1/backup/1234567890123456**', route => {
        const hash = route.request().url().split('/').at(-1);
        const headers = { 'access-control-allow-origin': '*' };
        return pieces.has(hash) ? route.fulfill({ headers, body: pieces.get(hash) }) : route.fulfill({ headers, json: manifest });
    });
    await vm(() => v.openBackup('original'));
    await page.getByPlaceholder('XXXX-XXXX-XXXX-XXXX').fill('1234-5678-9012-3456');
    await page.getByText('读取原版备份', { exact: true }).click();
    await wait(() => v.backup.preview || v.backup.error);
    assert.equal(await vm(() => v.backup.error), '');
    assert.deepEqual(await vm(() => [v.backup.preview.chats, v.backup.preview.hasConfig]), [2, false]);
    await confirm();
    assert.deepEqual(await selection(), expected);
    await vm(() => v.selectCharacter(v.characters.findIndex(item => item.uuid === 'original-card')));
    assert.equal(await vm(() => v.chatHistory[0].content), '分支聊天');
    await vm(() => v.switchStoryBranch('main'));
    assert.equal(await vm(() => v.chatHistory[0].content), '主线聊天');
    console.log('OK', width, 'reload, saved preferences, legacy slots, original cloud chats and branches, device keys retained');
}

// Optionally exercise a pinned upstream checkout without depending on it for normal tests.
async function runOriginalUploader(page, card, entries, pieces) {
    const ref = process.env.RPHUB_UPSTREAM_REF;
    assert.match(ref, /^[a-f0-9]{40}$/);
    const source = execFileSync('git', ['show', `${ref}:assets/js/cloud-backup.js`], { encoding: 'utf8' });
    const stored = Object.fromEntries(entries.map(({ name, id, hash }) => [`${name}_${id}`, JSON.parse(pieces.get(hash))]));
    pieces.clear();
    let manifest;
    await page.route('https://upload.invalid/v1/backup**', route => {
        const req = route.request(), url = new URL(req.url()), headers = { 'access-control-allow-origin': '*' };
        if (url.pathname.endsWith('/check')) {
            return route.fulfill({ headers, json: { missing: req.postDataJSON().hashes, uploadMethod: 'POST' } });
        }
        if (url.pathname.includes('/blobs/')) {
            const bytes = req.postDataBuffer();
            pieces.set(url.pathname.split('/').at(-1), req.headers()['x-blob-encoding'] === 'gzip' ? gunzipSync(bytes) : bytes);
            return route.fulfill({ headers, json: { ok: true } });
        }
        manifest = req.postDataJSON();
        return route.fulfill({ headers, json: { key: '1234567890123456' } });
    });
    await page.evaluate(() => { document.querySelector('meta[name="rphub-update-api"]').content = 'https://upload.invalid'; });
    await page.addScriptTag({ content: source });
    await page.evaluate(async ({ card, stored }) => {
        const db = window.RPHubStorage;
        window.RPHubStorage = {
            ...db, getStoredValue: async () => [card], getScopedStoredValue: async (name, id) => stored[`${name}_${id}`],
            readStorageKeys: async () => Object.keys(stored)
        };
        try {
            const uploader = RPHubCloudBackup.useCloudBackup({
                saveAll: async () => true, toast: (text, type) => { if (type === 'error') throw Error(text); }
            });
            await uploader.startCloudBackup();
        } finally {
            window.RPHubStorage = db;
        }
    }, { card, stored });
    assert.equal(pieces.size, entries.length + 1);
    assert.equal(manifest.characters[0].entries.length, entries.length);
    console.log('OK original upload', ref, pieces.size, 'blobs');
    return manifest;
}
