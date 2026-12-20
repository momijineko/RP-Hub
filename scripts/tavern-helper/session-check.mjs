import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const sample = {
    name: 'Session review', first_mes: 'DEFAULT_OPENING',
    alternate_greetings: ['ALT_ONE', 'ALT_TWO', 'ALT_THREE', 'ALT_FOUR'],
    mes_example: 'DIALOGUE_EXAMPLE', system_prompt: 'CARD_SYSTEM', post_history_instructions: 'CARD_TAIL'
};

async function checkImportRollback({ page, vm, wait }) {
    const before = await vm(async () => {
        const uuid = v.currentCharacter.uuid;
        window.readSession = async () => {
            const read = RPHubStorage.getScopedStoredValue;
            return [await read('chat', uuid), await read('chat', `${uuid}__branch__side`), await read('branches', uuid)];
        };
        const state = await readSession();
        const put = IDBObjectStore.prototype.put;
        window.restorePut = () => { IDBObjectStore.prototype.put = put; };
        IDBObjectStore.prototype.put = function (value, ...args) {
            const result = put.call(this, value, ...args);
            if (value?.activeBranchId === 'side') result.onsuccess = () => this.transaction.abort();
            return result;
        };
        v.showAddCharacterMenu = true;
        return state;
    });
    const records = [
        { type: 'rp-hub-branch-chat', version: 1, branches: [{ id: 'main' }, { id: 'side' }], activeBranchId: 'side' },
        { branchId: 'main', messages: [{ role: 'assistant', content: 'Incoming main' }] },
        { branchId: 'side', messages: [{ role: 'assistant', content: 'Incoming side' }] }
    ];
    try {
        await page.locator('input[accept*=".jsonl"]').setInputFiles({
            name:'branch.jsonl', mimeType:'application/x-ndjson', buffer:Buffer.from(records.map(r => JSON.stringify(r)).join('\n'))
        });
        await wait(() => v.toasts.some(t => t.message.includes('聊天记录') && t.message.includes('失败')));
    } finally {
        await vm(() => restorePut());
    }
    assert.equal(await vm(() => v.chatHistory[0].content), 'ALT_TWO');
    const after = await vm(() => readSession());
    assert.deepEqual(after.map(row => row?.[0]?.content), before.map(row => row?.[0]?.content));
    assert.deepEqual(after[2], before[2]);
    console.log('OK failed branch import leaves chat, side branch and registry unchanged');
}

async function checkSwitches({ page, vm, load, requests }, index) {
    const [file] = await Promise.all([page.waitForEvent('download'), vm(async () => {
        // Delay the export's directory read until the next session is on screen.
        const get = IDBObjectStore.prototype.get;
        let release;
        IDBObjectStore.prototype.get = function (key) {
            const request = get.call(this, key);
            if (String(key).endsWith(`branches_${v.currentCharacter.uuid}__session__${v.activeStorySessionId}`)) {
                request.addEventListener('success', event => {
                    event.stopImmediatePropagation();
                    release = () => request.onsuccess(event);
                }, { once: true });
            }
            return request;
        };
        try {
            v.openCharacterExportModal(v.currentCharacterIndex);
            v.confirmCharacterExport('chat');
            await v.switchStorySession('main');
        } finally {
            IDBObjectStore.prototype.get = get;
            release?.();
        }
    })]);
    const exported = JSON.parse((await readFile(await file.path(), 'utf8')).split('\n')[1]);
    const count = requests.length;
    const draft = await vm(async () => {
        const switching = v.switchStorySession(v.storySessions[1].id);
        v.userInput = 'Unsent during switch';
        await Promise.all([switching, v.sendMessage()]);
        const text = v.userInput;
        v.userInput = '';
        return text;
    });
    const sent = requests.length - count;
    await load({ name:'Other session', first_mes:'OTHER' }, index + 1);
    const result = await page.evaluate(async index => {
        const put = IDBObjectStore.prototype.put;
        let aborted = false;
        IDBObjectStore.prototype.put = function (value, key) {
            const req = put.call(this, value, key);
            if (!aborted && String(key).endsWith('last_active_char')) {
                aborted = true;
                req.onsuccess = () => this.transaction.abort();
            }
            return req;
        };
        try {
            await v.selectCharacter(index).catch(() => {});
        } finally {
            IDBObjectStore.prototype.put = put;
        }
        const retry = await v.selectCharacter(index + 1).catch(() => false);
        return { aborted, retry, name:v.currentCharacter.name };
    }, index);
    assert.deepEqual({ opening:exported.messages[0].content, draft, sent, ...result }, {
        opening:'ALT_FOUR', draft:'Unsent during switch', sent:0, aborted:true, retry:true, name:'Other session'
    });
    console.log('OK concurrent export, pending draft and retry after last-active write failure');
}

async function checkEditor({ page, vm, wait, boot }) {
    await vm(() => { v.editCharacter(v.currentCharacterIndex); v.editorTab = 'first_mes'; });
    const editor = page.locator('.greeting-editor:visible');
    const field = editor.getByLabel('开场白正文');
    const click = name => editor.getByRole('button', { name, exact:true }).click();
    await click('新增开场白');
    await field.fill('Second');
    await click('新增开场白');
    await field.fill('<b>New default</b>');
    await click('上移');
    await click('下移');
    await click('设为默认');
    assert.equal(await editor.getByLabel('选择开场白').inputValue(), '0');
    await click('静态预览');
    assert.equal(await editor.getByLabel('开场白预览').innerText(), 'New default');
    await click('返回编辑');
    await editor.getByLabel('选择开场白').selectOption('1');
    await click('删除开场白');
    assert.equal(await field.inputValue(), 'Second');
    await vm(() => v.saveCharacter());
    await boot();
    await wait(() => v.currentCharacter?.name === 'Other session' && !v.switchingConversation && v.chatHistory.length);
    assert.equal(await vm(() => v.chatHistory[0].content), 'OTHER');
    for (const type of ['png', 'json']) {
        const [file] = await Promise.all([page.waitForEvent('download'), page.evaluate(type => {
            v.openCharacterExportModal(v.currentCharacterIndex);
            v.confirmCharacterExport(type);
        }, type)]);
        const bytes = await readFile(await file.path());
        const { data } = type === 'png' ? await page.evaluate(bytes =>
            RPHubCardUtils.parsePngCharacterData(new Uint8Array(bytes)).data, [...bytes]) : JSON.parse(bytes);
        assert.equal(data.first_mes, '<b>New default</b>');
        assert.deepEqual(data.alternate_greetings, ['Second']);
    }
    await vm(() => v.quickNewSession(v.currentCharacterIndex));
    assert.equal(await vm(() => v.chatHistory[0].content), '<b>New default</b>');
    console.log('OK editor add, move, default, preview, delete, reload, PNG and JSON');
}

async function checkPausedStorage(vm) {
    const result = await vm(async () => {
        const db = RPHubStorage;
        db.setWritesPaused(true);
        try { await v.tavernHelper.install(); } finally { db.setWritesPaused(false); }
        const key = 'tavern_panels_delete_test';
        await db.setStoredValue(key, 'original');
        const remove = IDBObjectStore.prototype.delete;
        let failed = false;
        IDBObjectStore.prototype.delete = function (id) {
            const req = remove.call(this, id);
            if (String(id).endsWith(key)) req.addEventListener('success', () => this.transaction.abort());
            return req;
        };
        try { await db.deleteStoredValue(key); } catch { failed = true; }
        finally { IDBObjectStore.prototype.delete = remove; }
        const retained = await db.getStoredValue(key);
        await db.deleteStoredValue(key);
        return { installed:v.tavernHelper.installed, failed, retained };
    });
    assert.deepEqual(result, { installed:false, failed:true, retained:'original' });
    console.log('OK paused install and aborted removal do not report success');
}

async function checkStalledUpdate({ page, vm, wait, load }) {
    await load({ name:'Slow listener', first_mes:'Welcome', extensions:{
        tavern_helper:{ scripts:[{ enabled:true, content:
            'eventOn(tavern_events.MESSAGE_SENT, () => new Promise(() => {}));' }] }
    } }, await vm(() => v.characters.length));
    await vm(async () => { await v.tavernHelper.install(); await v.tavernHelper.toggle(); });
    await wait(() => v.tavernHelper.available);
    await vm(() => v.tavernHelper.authorize());
    await wait(() => v.tavernHelper.active && !v.tavernHelper.pending);
    await vm(() => { v.chatHistory.push({ role:'user', content:'Keep this turn' }); });
    await wait(() => v.tavernHelper.pending);
    await page.waitForFunction(() => !v.tavernHelper.pending, undefined, { timeout:18000 });
    assert.match(await vm(() => v.tavernHelper.status), /超时/);
    assert.equal(await page.locator('.tavern-frame').count(), 0);
    assert.equal(await vm(() => v.chatHistory.at(-1).content), 'Keep this turn');
    await vm(() => v.tavernHelper.restart());
    await wait(() => v.tavernHelper.active && !v.tavernHelper.pending);
    await vm(() => v.tavernHelper.uninstall());
    console.log('OK stalled update falls back to text and helper can restart');
}

export async function checkSessions({ page, vm, wait, boot, load, requests }) {
    const index = await vm(() => v.characters.length);
    await load(sample, index);
    const selector = page.getByLabel('选择初始开场白').first();
    await selector.selectOption('2');
    await wait(async () => (await RPHubStorage.getScopedStoredValue('chat', v.currentCharacter.uuid))?.[0]?.content === 'ALT_TWO');
    await checkImportRollback({ page, vm, wait });
    await boot();
    await wait(() => v.currentCharacter?.name === 'Session review' && v.greetingChoice?.current === 2);
    assert.equal(await selector.inputValue(), '2');
    assert.equal(await selector.locator('option').count(), 5);
    await vm(async () => { v.userInput = 'Turn one'; await v.sendMessage(); });
    const prompt = JSON.stringify(requests.at(-1).messages);
    assert.equal(prompt.split('ALT_TWO').length, 2);
    assert.equal(prompt.split('DIALOGUE_EXAMPLE').length, 2);
    assert.doesNotMatch(prompt, /ALT_ONE|DEFAULT_OPENING|CARD_SYSTEM|CARD_TAIL/);
    assert.equal(await vm(() => v.greetingChoice), null);
    await vm(async () => { v.userInput = 'Turn two'; await v.sendMessage(); });
    const saved = await vm(() => v.chatHistory.map(m => m.content));
    await vm(() => v.currentView = 'characters');
    await vm(() => { v.characterGridView = true; v.characterSearchQuery = 'Session review'; });
    await page.getByRole('button', { name:'新建会话', exact:true }).first().click();
    await wait(() => v.currentView === 'chat' && v.storySessions.length === 2 && !v.storySessionSwitching);
    assert.deepEqual(await vm(() => v.chatHistory.map(m => m.content)), ['DEFAULT_OPENING']);
    await selector.selectOption('4');
    await vm(() => v.switchStorySession('main'));
    assert.deepEqual(await vm(() => v.chatHistory.map(m => m.content)), saved);
    await page.addInitScript(uuid => {
        if (self !== top || sessionStorage.getItem('delayedRestore')) return;
        const get = IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get = function (key) {
            const req = get.call(this, key);
            if (String(key).endsWith(`sessions_${uuid}`)) {
                IDBObjectStore.prototype.get = get;
                sessionStorage.setItem('delayedRestore', '1');
                req.addEventListener('success', event => {
                    event.stopImmediatePropagation();
                    setTimeout(() => req.onsuccess(event), 350);
                }, { once:true });
            }
            return req;
        };
    }, await vm(() => v.currentCharacter.uuid));
    await boot();
    await wait(() => v.storySessions.length === 2);
    assert.equal(await vm(() => sessionStorage.getItem('delayedRestore')), '1');
    assert.deepEqual(await vm(() => v.chatHistory.map(m => m.content)), saved);
    await vm(() => v.switchStorySession(v.storySessions[1].id));
    assert.deepEqual(await vm(() => v.chatHistory.map(m => m.content)), ['ALT_FOUR']);
    console.log('OK five openings, one copy in prompt, card quick-create, two-turn isolation and reload');
    await checkSwitches({ page, vm, load, requests }, index);
    await checkEditor({ page, vm, wait, boot });
    await checkPausedStorage(vm);
    await checkStalledUpdate({ page, vm, wait, load });
}
