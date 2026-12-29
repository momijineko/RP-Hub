import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const sample = {
    name: 'Bridge', description: 'Current character', first_mes: 'Welcome <MENU>',
    character_book: { entries: [
        { id: 37, comment: 'Base', constant: true, content: 'ORIGINAL_BOOK', position: 'before_char' },
        { id: 52, comment: 'Scan', keys: ['SCAN_ONLY'], secondary_keys: ['/SecondK[e]y/'],
            use_regex: true, selectiveLogic: 3, content: 'FOUND_BY_SCAN' }
    ] },
    extensions: {
        tavern_helper: { scripts: [{ enabled: true, content: `
            if (typeof getPreset === 'function') {
                window.eventsSeen = [];
                eventOn(tavern_events.GENERATION_STARTED, () => eventsSeen.push('start'));
                eventOn(tavern_events.GENERATION_ENDED, id => {
                    eventsSeen.push('end');
                    const reply = getChatMessages(id)[0];
                    updateVariablesWith(vars => ({...vars, lastRole:reply.role, lastId:id}));
                });
                eventOn(tavern_events.GENERATION_STOPPED, () => eventsSeen.push('stop'));
                eventOnce(tavern_events.GENERATION_ENDED, () => eventsSeen.push('once'));
                eventOn(tavern_events.MESSAGE_SENT, () => injectPrompts([
                    {id:'turn', role:'system', content:'SENT_EVENT', depth:1}
                ], {once:true}));
            }` }] },
        regex_scripts: [{ placement: [2], findRegex: '<MENU>', replaceString: `<body><button>Pick</button>
            <script>document.querySelector('button').onclick = async () => {
                await setLorebookEntries('card',[{uid:37,content:'SESSION_BOOK'}]);
                injectPrompts([{id:'panel',content:'PANEL_PROMPT',role:'assistant',depth:1}]);
                await triggerSlash('/pass SecondKey | /send {{pipe}}');
            }</script></body>` }]
    }
};

// Keep a real read/write transaction ahead of the book put, including any queued autosave.
async function checkDelayedWrite({ page, vm, inside, wait }, scenario) {
    const content = { slow: 'LATEST_BOOK', edit: 'INVALIDATED_BOOK', timeout: 'EXPIRED_BOOK' }[scenario];
    await page.evaluate(content => {
        const store = RPHubStorage.getMainDb().transaction('store', 'readwrite').objectStore('store');
        const until = performance.now() + 16000;
        const put = IDBObjectStore.prototype.put;
        window.startedWrite = false;
        window.releaseWrite = () => {
            IDBObjectStore.prototype.put = put;
            window.releaseWrite = null;
        };
        IDBObjectStore.prototype.put = function (value, ...args) {
            const request = put.call(this, value, ...args);
            if (Array.isArray(value) && value.at(-1)?.tavernBook?.json.includes(content)) window.startedWrite = true;
            return request;
        };
        const hold = () => {
            if (window.releaseWrite && performance.now() < until) store.get('hold-book').onsuccess = hold;
        };
        hold();
    }, content);
    try {
        await inside(marker => {
            window.writeResult = null;
            setLorebookEntries('card', [{ uid: 37, content: marker }])
                .then(() => { window.writeResult = true; }, () => { window.writeResult = false; });
        }, content);
        await wait(() => window.startedWrite);
        await inside(tag => updateVariablesWith(vars => ({ ...vars, queued: tag })), scenario);
        await wait(tag => v.chatHistory.at(-1).tavernState?.chat.queued === tag, scenario);
        if (scenario === 'edit') {
            await vm(() => {
                v.editMessage(1);
                v.chatHistory[1].editMessageContent = 'Edited early turn';
                window.editDone = v.saveEditMessage(1);
            });
        } else {
            // Cross the old client timeout or the actual host deadline while IndexedDB is busy.
            await page.waitForTimeout(scenario === 'slow' ? 2300 : 10300);
            if (scenario === 'slow') assert.equal(await inside(() => window.writeResult), null);
        }
    } finally {
        await vm(() => releaseWrite());
    }
    if (scenario === 'edit') await vm(() => editDone);
    const frame = await (await page.locator('iframe[title="酒馆助手运行时"]').elementHandle()).contentFrame();
    await frame.waitForFunction(() => typeof window.writeResult === 'boolean');
    assert.equal(await inside(() => window.writeResult), scenario === 'slow');
    const [live, stored] = await vm(async () => [v.chatHistory,
        await RPHubStorage.getScopedStoredValue('chat', v.currentCharacter.uuid)]);
    for (const history of [live, stored]) {
        if (scenario === 'edit') {
            assert.equal(history[1].content, 'Edited early turn');
            assert.equal(history.slice(1).some(message => message.tavernBook), false);
            assert.match(history[0].tavernBook.json, /SESSION_BOOK/);
        } else {
            assert.match(history.at(-1).tavernBook.json, /LATEST_BOOK/);
            assert.equal(history.at(-1).tavernState.chat.queued, scenario);
        }
    }
    console.log(`OK ${scenario} book write: receipt, memory and IndexedDB agree`);
}

async function checkWriteFailure({ vm, inside, first }) {
    await vm(() => {
        window.abortedBooks = 0;
        window.originalPut = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (value, ...args) {
            const request = originalPut.call(this, value, ...args);
            if (Array.isArray(value) && value.at(-1)?.tavernBook?.json.includes('FAILED_BOOK')) {
                request.addEventListener('success', () => {
                    window.abortedBooks++;
                    this.transaction.abort();
                });
            }
            return request;
        };
    });
    try {
        assert.equal(await inside(() => setLorebookEntries('card', [{ uid:37, content:'FAILED_BOOK' }])
            .then(() => 'accepted', error => error.message)), '会话世界书更新未被接受');
        assert.equal(await vm(() => abortedBooks), 3);
        assert.ok(await vm(() => v.tavernHelper.diagnostics.some(s => s.includes('未保存'))));
        await vm(() => RPHubStorage.setWritesPaused(true));
        assert.equal(await inside(() => setLorebookEntries('card', [{ uid:37, content:'PAUSED_BOOK' }])
            .then(() => true, () => false)), false);
        await vm(() => v.tavernHelper.resetBook());
    } finally {
        await vm(() => {
            IDBObjectStore.prototype.put = originalPut;
            RPHubStorage.setWritesPaused(false);
        });
    }
    assert.equal(await first(), 'LATEST_BOOK');
    assert.match(await vm(() => v.chatHistory.at(-1).tavernBook.json), /LATEST_BOOK/);
    assert.match(await vm(async () => (await RPHubStorage.getScopedStoredValue('chat', v.currentCharacter.uuid))
        .at(-1).tavernBook.json), /LATEST_BOOK/);
    console.log('OK transaction abort after put, paused writes and failed reset preserve the committed book');
}

async function download(page, action) {
    const [file] = await Promise.all([page.waitForEvent('download'), page.evaluate(action)]);
    return readFile(await file.path());
}

async function checkWorkshop({ page, vm, wait, boot, load, ready, readyFrames }) {
    const documentNote = '<!DOCTYPE html><html><head><title>Hidden</title></head>' +
        '<body><div style="color:green"><b>Fenced note</b></div></body></html>';
    const greeting = `~~~html\n${documentNote}\n~~~`;
    const menu = (fence, text) => `${fence}html\n<body><button>${text}</button><script>
        document.querySelector('button').onclick = () => createChatMessages([{ role:'user', message:'${text}' }]);
        </script></body>\n${fence}`;
    const firstMenu = menu('```', 'Menu A'), secondMenu = menu('~~~', 'Menu B');
    const data = {
        name: 'Workshop copy', first_mes: '**Hello**', description:'Original', alternate_greetings: [greeting,
            `${greeting}\n${firstMenu}`, `${firstMenu}\n${greeting}`,
            `${greeting}\n${firstMenu}\n${secondMenu}\n${firstMenu}`, documentNote,
            firstMenu.replace('<body>', '<section>').replace('</body>', '</section>')],
        mes_example: 'Example', system_prompt: 'System', post_history_instructions: 'Tail',
        extensions: { tavern_helper: { scripts: [{ enabled:true, content:'void 0;' }] } },
        character_book: { entries: [{ id:0, content:'Book', keys:['blue'], secondary_keys:['red', 'green'],
            extensions: { role:2, selectiveLogic:3, position:4 } }] }
    };
    await page.goto(new URL('character/index.html', page.url()).href, { waitUntil:'domcontentloaded' });
    await wait(() => window.v = document.querySelector('#app')?.__vue_app__?._container?._vnode?.component?.proxy);
    await page.locator('input[accept*=".png,.json"]').setInputFiles({
        name:'workshop.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify({ data }))
    });
    await wait(() => v.currentCharacter.name === 'Workshop copy');
    await page.getByLabel('选择开场白').selectOption('1');
    await page.getByRole('button', { name:'静态预览' }).click();
    const preview = page.frameLocator('iframe[title="开场白预览"]');
    await preview.locator('.helper-static-html b').waitFor();
    assert.equal(await preview.locator('body').innerText(), 'Fenced note');
    await vm(() => {
        v.showPreview = false;
        v.pendingDiffs = [{ selected:true, kind:'fields', field:'description', original:'Original', modified:'Revised' }];
        v.applyConfirmedDiffs();
    });
    const exported = JSON.parse(await download(page, () => v.exportCharacterCard('json'))).data;
    assert.equal(exported.description, 'Revised');
    assert.equal(exported.first_mes, data.first_mes);
    const entry = exported.character_book.entries[0];
    assert.deepEqual([entry.id, entry.uid, entry.secondary_keys, entry.selectiveLogic, entry.role],
        [0, 0, ['red', 'green'], 3, 2]);
    assert.deepEqual(exported.alternate_greetings, data.alternate_greetings);
    for (const key of ['mes_example', 'system_prompt', 'post_history_instructions']) assert.equal(exported[key], data[key]);
    await boot();
    await load(exported, await vm(() => v.characters.length));
    await wait(() => v.tavernHelper.available);
    const choose = index => page.getByLabel('选择初始开场白').first().selectOption(String(index));
    await choose(2);
    const note = page.locator('.markdown-body:visible .helper-static-html b').first();
    assert.equal(await note.innerText(), 'Fenced note');
    assert.equal(await page.locator('.tavern-frame').count(), 0);
    await choose(1);
    await vm(() => v.tavernHelper.authorize());
    await ready();
    assert.equal(await note.innerText(), 'Fenced note');
    assert.equal(await page.locator('.tavern-frame:not([hidden])').count(), 0);
    assert.equal(await vm(() => v.chatHistory[0].content), greeting);
    for (const index of [2, 3, 4]) {
        await choose(index);
        const count = index === 4 ? 2 : 1;
        await readyFrames(count);
        assert.equal(await note.innerText(), 'Fenced note');
        assert.equal(await vm(() => v.chatHistory[0].content), data.alternate_greetings[index - 1]);
        const frames = page.frameLocator('.tavern-frame:not([hidden])');
        const label = count === 2 ? 'Menu B' : 'Menu A';
        await frames.last().getByRole('button', { name:label }).click();
        await wait(text => v.userInput === text, label);
    }
    await choose(5);
    await ready();
    assert.equal(await page.locator('.tavern-frame:not([hidden])').count(), 0);
    assert.equal(await page.locator('.markdown-body:visible').first().innerText(), 'Fenced note');
    await choose(6);
    await readyFrames(1);
    await page.frameLocator('.tavern-frame:not([hidden])').getByRole('button', { name:'Menu A' }).click();
    await wait(() => v.userInput === 'Menu A');
    await choose(1);
    await ready();
    await vm(async () => {
        v.editCharacter(v.currentCharacterIndex);
        v.editingCharacter.data.alternate_greetings[0] = 'New card note';
        await v.saveCharacter();
    });
    await wait(() => v.tavernHelper.available && !v.tavernHelper.authorized);
    assert.equal(await note.innerText(), 'Fenced note');
    console.log('OK workshop export, static preview and mixed static/interactive openings in both orders');
}

async function checkBackupCopy({ page, vm, wait, ready, first }) {
    const original = await vm(async () => {
        const card = v.currentCharacter;
        const entries = [{ name:'chat', id:card.uuid, value:v.chatHistory }];
        const snapshot = { format:'rp-hub-local-backup', version:1, items:[{ card, entries }] };
        await v.previewBackup(new File([JSON.stringify(snapshot)], 'duplicate.json'));
        return [card.uuid, card.name, v.backup.preview?.copies];
    });
    assert.equal(original[2], 1);
    await vm(async () => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (value, ...args) {
            const request = put.call(this, value, ...args);
            if (Array.isArray(value) && value.at(-1)?.name?.endsWith('（导入）')) {
                request.onsuccess = () => this.transaction.abort();
            }
            return request;
        };
        try { await v.importBackup(); }
        finally { IDBObjectStore.prototype.put = put; }
    });
    assert.ok(await vm(() => v.backup.error));
    await Promise.all([page.waitForEvent('domcontentloaded'), vm(() => v.importBackup())]);
    await wait(() => window.v = document.querySelector('#app')?.__vue_app__?._container?._vnode?.component?.proxy);
    await wait(name => !v.switchingConversation && v.currentCharacter && v.characters.at(-1).name === `${name}（导入）`, original[1]);
    assert.equal(await vm(() => v.selectCharacter(v.characters.length - 1)), true);
    await wait(() => v.tavernHelper.available && v.switchingCharacterIndex === -1);
    assert.notEqual(await vm(() => v.currentCharacter.uuid), original[0]);
    assert.equal(await vm(() => v.tavernHelper.authorized), false);
    await vm(() => v.tavernHelper.authorize());
    await vm(() => v.tavernHelper.toggleCompat());
    await ready();
    assert.equal(await first(), 'SESSION_BOOK');
    console.log('OK duplicate backup UUID remapped on retry with new name and without consent');
}

async function checkChatCopy({ page, vm, wait, load, ready, first, inside }) {
    const uuid = await vm(() => v.currentCharacter.uuid);
    const oldHash = await vm(() => v.chatHistory.findLast(m => m.tavernBook).tavernBook.bookHash);
    await vm(async () => {
        v.editCharacter(v.currentCharacterIndex);
        v.editingCharacter.data.description = 'Revised profile';
        await v.saveCharacter();
    });
    await ready();
    const card = JSON.parse(await download(page, () => {
        v.openCharacterExportModal(v.currentCharacterIndex);
        v.confirmCharacterExport('json');
    })).data;
    assert.equal(card.description, 'Revised profile');
    const chat = await download(page, () => {
        // Old local snapshots only had the UUID-bound fingerprint.
        delete v.chatHistory[0].tavernBook.bookHash;
        v.openCharacterExportModal(v.currentCharacterIndex);
        v.confirmCharacterExport('chat');
    });
    const [manifest, ...branches] = chat.toString().split('\n').map(line => JSON.parse(line));
    const messages = branches.find(b => b.branchId === manifest.activeBranchId).messages;
    const latest = messages.findLast(m => m.tavernBook).tavernBook;
    assert.ok(latest.bookHash);
    assert.notEqual(latest.bookHash, oldHash);
    assert.equal(await vm(() => v.chatHistory.findLast(m => m.tavernBook).tavernBook.bookHash), oldHash);
    assert.equal(messages[0].tavernBook.bookHash, latest.bookHash);
    assert.equal(await vm(() => v.chatHistory[0].tavernBook.bookHash), undefined);

    async function importCopy(data) {
        await load(data, await vm(() => v.characters.length));
        await wait(() => v.tavernHelper.available);
        assert.notEqual(await vm(() => v.currentCharacter.uuid), uuid);
        await vm(() => v.showAddCharacterMenu = true);
        await page.locator('input[accept*=".png,.json"]').setInputFiles({
            name: 'chat.jsonl', mimeType: 'application/x-ndjson', buffer: chat
        });
        await wait(() => v.chatHistory.some(m => m.tavernBook?.json.includes('LATEST_BOOK')));
        assert.equal(await vm(() => v.tavernHelper.authorized), false);
        assert.equal(await page.locator('.tavern-frame').count(), 0);
        await vm(() => v.tavernHelper.authorize());
        await vm(() => v.tavernHelper.toggleCompat());
        await ready();
    }
    await importCopy(card);
    assert.equal(await first(), 'LATEST_BOOK');
    assert.deepEqual(await vm(() => v.tavernHelper.diagnostics), []);
    assert.notEqual(await vm(() => v.chatHistory.findLast(m => m.tavernBook).tavernBook.fingerprint), latest.fingerprint);
    await vm(async () => {
        v.editCharacter(v.currentCharacterIndex);
        v.editingCharacter.data.description = 'Second edit after import';
        await v.saveCharacter();
    });
    await ready();
    assert.equal(await first(), 'LATEST_BOOK');
    await checkDelayedWrite({ page, vm, inside, wait }, 'edit');
    await ready();
    assert.equal(await first(), 'SESSION_BOOK');
    await vm(() => v.createStoryBranch(0));
    await ready();
    assert.equal(await first(), 'SESSION_BOOK');
    await checkBackupCopy({ page, vm, wait, ready, first });
    card.character_book.entries[0].content = 'OTHER_BOOK';
    await importCopy(card);
    assert.equal(await first(), 'OTHER_BOOK');
    assert.ok(await vm(() => v.tavernHelper.diagnostics.some(s => s.includes('不匹配'))));
    console.log('OK card and JSONL re-import, fresh consent, legacy floor and unrelated book isolation');
}

export async function checkCompat({ page, vm, wait, boot, load, readyFrames, requests, index, reject, expectRisk }) {
    const core = async () => (await page.locator('iframe[title="酒馆助手运行时"]').elementHandle()).contentFrame();
    const inside = async (fn, arg) => (await core()).evaluate(fn, arg);
    const ready = () => wait(() => v.tavernHelper.active && !v.tavernHelper.pending);
    const first = () => inside(async () => (await getWorldbook('card')).find(e => e.uid === 37).content);
    const send = async text => {
        await page.evaluate(async text => { v.userInput = text; await v.sendMessage(); }, text);
        await ready();
        return requests.at(-1).messages;
    };
    await load(sample, index);
    await wait(() => v.tavernHelper.available);
    await vm(() => {
        v.user.description = 'Current persona';
        v.user.preferences = 'not-shared';
        v.presets.push({ name: 'Custom', role: 'system', content: 'PRESET_TEST', enabled: true });
        return v.tavernHelper.authorize();
    });
    await readyFrames(1);
    assert.equal(await vm(() => v.tavernHelper.compat), false);
    assert.equal(await inside(() => [window.getPreset, window.replaceWorldbook, window.injectPrompts,
        window.triggerSlash, SillyTavern.getContext().characters].every(x => x === undefined)), true);
    await vm(() => v.currentView = 'settings');
    const toggle = page.locator('#tavern-helper-settings label').filter({ has: page.getByLabel('SillyTavern 兼容层') });
    reject(true);
    await expectRisk(() => toggle.click(), '预设', '注入提示词');
    assert.equal(await vm(() => v.tavernHelper.compat), false);
    reject(false);
    await toggle.click();
    await wait(() => v.tavernHelper.compat);
    await readyFrames(1);
    assert.ok(await toggle.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
    if (process.env.COMPAT_SCREEN) await page.locator('#tavern-helper-settings').screenshot({ path: process.env.COMPAT_SCREEN });
    await vm(() => v.currentView = 'chat');
    const details = await inside(async () => {
        const c = SillyTavern.getContext(), p = getPreset('in_use'), character = await getCharacter('current');
        const copy = getPreset(getLoadedPresetName());
        copy.prompts.find(x => x.name === 'Custom').content = 'MUTATED';
        const blocked = await Promise.all([
            getCharacter('other'), getWorldbook('other'), triggerSlash('/send bad | /unsupported'),
            triggerSlash('/setvar key=constructor bad'), triggerSlash('/trigger')
        ].map(p => p.then(() => false, () => true)));
        return [
            getCharacterNames(), getCurrentCharacterId(), character.description, character.worldbook, character.first_messages,
            getPersonaNames(), getPersona('current').description, getPresetNames(), p.settings.should_stream,
            getPreset('in_use').prompts.find(x => x.name === 'Custom').content, c.characters.length, c.characterId,
            c.chatMetadata === c.chat_metadata, getTavernRegexes({ type: 'character' }).length, blocked.every(Boolean),
            !/private-local|not-shared|apiKey|apiProviderKeys/.test(JSON.stringify([p, { ...c, eventSource: null }, character, getPersona('current')])),
            (await getLorebookEntries('card', {filter:{comment:'Base'}}))[0].uid
        ];
    });
    assert.deepEqual(details, [['Bridge'], 'current.png', 'Current character', 'card', ['Welcome <MENU>'],
        ['Tester'], 'Current persona', ['in_use', 'RP-Hub'], false, 'PRESET_TEST', 1, '0', true, 1, true, true, 37]);
    assert.equal(await vm(() => v.userInput), '');
    await vm(() => v.settings.temperature = 0.57);
    await (await core()).waitForFunction(() => getPreset().settings.temperature === 0.57);
    const count = requests.length;
    assert.deepEqual(await inside(async () => {
        const { new_entries } = await createWorldbookEntries('card', [{ name: 'Added', content: 'ADDED_BOOK',
            position: { type: 'at_depth', depth: 1, role: 'system' } }]);
        await updateWorldbookWith('card', async rows => rows.map(row => row.uid === 37 ? { ...row, content: 'CORE_BOOK' } : row));
        const id = await createLorebookEntry('card', {comment:'Delete', content:'DELETED_BOOK', type:'constant'});
        const deleted = await deleteWorldbookEntries('card', e => e.uid === id);
        return [new_entries.length, deleted.deleted_entries.length, (await getWorldbook('card')).length,
            await triggerSlash('/setvar key=score 10 | /incvar score | /getvar score')];
    }), [1, 1, 3, '11']);
    const panel = await (await page.locator('.tavern-frame:not([hidden])').elementHandle()).contentFrame();
    await panel.waitForFunction(async () => (await getWorldbook('card'))[0].content === 'CORE_BOOK');
    await panel.waitForFunction(() => getVariables().score === 11);
    await inside(() => {
        window.oldVariables = updateVariablesWith(async vars => {
            await new Promise(resolve => { window.resumeVariables = resolve; });
            return { ...vars, source: 'older' };
        }).then(() => true, () => false);
    });
    await panel.evaluate(() => updateVariablesWith(vars => ({ ...vars, source: 'newer' })));
    await (await core()).waitForFunction(() => getVariables().source === 'newer');
    assert.equal(await inside(() => { resumeVariables(); return oldVariables; }), false, 'stale variable update');
    assert.equal(await inside(() => getVariables().source), 'newer');
    assert.equal(await vm(() => v.chatHistory[0].tavernState.chat.source), 'newer');
    await inside(() => {
        window.staleWrite = updateWorldbookWith('card', async rows => {
            await new Promise(resolve => { window.continueEdit = resolve; });
            return rows;
        }).then(() => true, () => false);
    });
    await (await core()).waitForFunction(() => typeof continueEdit === 'function');
    await panel.locator('button').click();
    await wait(() => v.userInput === 'SecondKey' && v.tavernHelper.modifiedBook);
    await (await core()).waitForFunction(async () => (await getLorebookEntries('card')).some(e => e.content === 'SESSION_BOOK'));
    assert.equal(await inside(() => { continueEdit(); return staleWrite; }), false);
    assert.equal(await vm(() => v.currentCharacter.worldInfo[0].content), 'ORIGINAL_BOOK');
    assert.equal(await vm(() => v.worldInfo.find(e => e.comment === 'Base').content), 'ORIGINAL_BOOK');
    await inside(() => {
        injectPrompts([{id:'first', content:'ONCE_{{user}}', filter:async () => true},
            {id:'scan', content:'SCAN_ONLY', position:'none', should_scan:true}], {once:true});
        injectPrompts([{id:'always', content:'EVERY_TURN', depth:1},
            {id:'filtered', content:'FILTERED', filter:() => false}]);
        injectPrompts([{id:'remove', content:'UNINJECTED'}]).uninject();
    });
    assert.equal(requests.length, count);
    await page.locator('button[title="发送"]:visible').first().click();
    await wait(() => v.chatHistory.length === 3 && !v.isGenerating);
    await ready();
    assert.equal(requests.length, count + 1);
    await wait(() => v.chatHistory.at(-1).tavernState?.chat.lastRole === 'assistant'
        && v.chatHistory.at(-1).tavernState.chat.lastId === 2);
    const sent = requests.at(-1).messages;
    const prompt = JSON.stringify(sent);
    for (const marker of ['PANEL_PROMPT', 'SENT_EVENT', 'ONCE_Tester', 'SESSION_BOOK', 'ADDED_BOOK', 'FOUND_BY_SCAN', 'EVERY_TURN']) {
        assert.equal(prompt.split(marker).length, 2, marker);
    }
    assert.ok(sent.some(m => m.role === 'assistant' && m.content === 'PANEL_PROMPT'));
    assert.ok(sent.some(m => m.role === 'system' && m.content.includes('ADDED_BOOK')));
    assert.doesNotMatch(prompt, /ORIGINAL_BOOK|DELETED_BOOK|UNINJECTED|FILTERED|SCAN_ONLY|MUTATED/);
    await inside(() => {
        window.oldBookUpdate = updateWorldbookWith('card', async rows => {
            await new Promise(resolve => { window.resumeBookUpdate = resolve; });
            rows[0].content = 'WRONG_FLOOR';
            return rows;
        }).then(() => true, () => false);
    });
    await (await core()).waitForFunction(() => typeof resumeBookUpdate === 'function');
    const second = JSON.stringify(await send('Second turn'));
    assert.equal(await inside(() => { resumeBookUpdate(); return oldBookUpdate; }), false, 'stale floor update');
    assert.equal(await first(), 'SESSION_BOOK');
    assert.match(second, /EVERY_TURN/);
    assert.match(second, /SESSION_BOOK/);
    assert.doesNotMatch(second, /PANEL_PROMPT|ONCE_Tester|FOUND_BY_SCAN/);
    assert.deepEqual(await inside(() => eventsSeen), ['start', 'end', 'once', 'start', 'end']);
    await inside(() => { injectPrompts([{id:'abort', content:'ABORT_ONCE'}], { once:true }); });
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route('**/chat/completions', async route => {
        await held;
        await route.abort().catch(() => {});
    }, { times: 1 });
    try {
        const blocked = page.waitForRequest('**/chat/completions');
        await vm(() => { v.userInput = 'Stop test'; void v.sendMessage(); });
        assert.match(JSON.stringify((await blocked).postDataJSON().messages), /ABORT_ONCE/);
        await vm(() => v.stopGeneration());
        await wait(() => !v.isGenerating);
    } finally { release(); }
    await ready();
    await (await core()).waitForFunction(() => eventsSeen.at(-1) === 'stop');
    assert.doesNotMatch(JSON.stringify(await send('After stop')), /ABORT_ONCE/);
    assert.deepEqual(await vm(() => v.tavernHelper.diagnostics), []);
    console.log('OK scoped identity, preset, slash, modern/legacy worldbooks, panel sync and prompt lifecycle');

    await checkDelayedWrite({ page, vm, inside, wait }, 'slow');
    await checkDelayedWrite({ page, vm, inside, wait }, 'timeout');
    assert.equal(await first(), 'LATEST_BOOK');
    await checkWriteFailure({ vm, inside, first });
    await boot();
    await ready();
    assert.equal(await first(), 'LATEST_BOOK');
    await vm(() => v.createStoryBranch(0));
    await readyFrames(1);
    assert.equal(await first(), 'SESSION_BOOK');
    await vm(() => v.tavernHelper.resetBook());
    assert.equal(await first(), 'ORIGINAL_BOOK');
    await vm(() => v.switchStoryBranch(v.storyBranches[0].id));
    await ready();
    assert.equal(await first(), 'LATEST_BOOK');
    await vm(() => v.quickNewSession(v.currentCharacterIndex));
    await readyFrames(1);
    assert.equal(await first(), 'ORIGINAL_BOOK');
    assert.equal(await inside(() => getVariables().score), undefined);
    await vm(() => v.switchStorySession(v.storySessions[0].id));
    await ready();
    assert.equal(await first(), 'LATEST_BOOK');
    assert.equal(await inside(() => getVariables().score), 11);
    await vm(() => v.tavernHelper.toggleCompat());
    await ready();
    assert.equal(await first(), 'ORIGINAL_BOOK');
    assert.equal(await inside(() => typeof window.injectPrompts), 'undefined');
    const disabled = JSON.stringify(await send('Compatibility off'));
    assert.match(disabled, /ORIGINAL_BOOK/);
    assert.doesNotMatch(disabled, /LATEST_BOOK|SESSION_BOOK|ADDED_BOOK|EVERY_TURN|SENT_EVENT/);
    await checkChatCopy({ page, vm, wait, load, ready, first, inside });
    await checkWorkshop({ page, vm, wait, boot, load, ready, readyFrames });
    await load({ name:'Panel only', first_mes:`<body><output></output><script>
        document.querySelector('output').textContent = window.parent.TavernHelper.getCurrentMessageId();
        </script></body>` }, await vm(() => v.characters.length));
    await wait(() => v.tavernHelper.available);
    assert.equal(await vm(() => v.tavernHelper.authorized), false);
    assert.equal(await page.locator('.markdown-body:visible').first().innerText(), '此交互界面需要酒馆助手');
    await vm(() => v.tavernHelper.authorize());
    await readyFrames(1);
    assert.equal(await page.frameLocator('.tavern-frame:not([hidden])').locator('output').textContent(), '0');
    console.log('OK reload, branch rollback, restore original, new session and permission withdrawal');
}
