const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const novel = require('../assets/js/novel-import.js');

const html = fs.readFileSync(require.resolve('../novel/index.html'), 'utf8');

// Run the page setup with controlled I/O and no browser lifecycle or timers.
function createPage(write, requestChatCompletion = assert.fail, read = assert.fail) {
    const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'))
        .replace(/const readLibrary = async [\s\S]*?\n                \};/, 'const readLibrary = read;')
        .replace(/const writeLibrary = async [\s\S]*?\n                \};/, 'const writeLibrary = async () => {};')
        .replace(/const commitLibrary = async [\s\S]*?\n                \};/, 'const commitLibrary = value => write(NOVEL_LIBRARY_STORAGE_KEY, value);')
        .replace(/const downloadBook = \(content, format\) => \{[\s\S]*?\n                \};/,
            'const downloadBook = (content, format) => window.downloads.push({content, format});')
        .replace('desk, openDesk, resetPreview,', 'loadBook, restoreBook, parseTxtBackup, saveMutation, generateChapterComments, desk, openDesk, resetPreview,');
    let page;
    const noop = () => {};
    const Vue = {
        ref: value => ({ value }), computed: get => ({ get value() { return get(); } }),
        onMounted: noop, watch: noop, nextTick: noop, toRaw: value => value,
        createApp: app => ({ mount() { page = app.setup(); } })
    };
    const window = { downloads: [], RPHubApiUtils: { buildApiEndpoint: noop }, RPHubUtils: { getToastIcon: noop, generateUUID: () => crypto.randomUUID() },
        RPHubApiClient: { requestChatCompletion } };
    const alerts = [];
    new Function('Vue', 'NovelImport', 'window', 'read', 'write', 'console', 'setTimeout', 'alert', 'DOMPurify', 'document', script)(
        Vue, novel, window, read, write, { error: noop }, noop, message => alerts.push(message), { sanitize: text => text }, { getElementById: noop });
    page.alerts = alerts;
    page.downloads = window.downloads;
    page.libraryState.value = 'ready';
    page.books.value = ['old', 'next'].map(id => ({ id, novel: { title: id }, characters: [], chapters: [] }));
    page.loadBook('old');
    return page;
}

function failWrite() { throw new Error('storage full'); }

const flush = () => new Promise(resolve => setImmediate(resolve));

function modelPage(request, write = () => {}) {
    const page = createPage(write, request);
    Object.assign(page.settings.value, { apiUrl: 'test', apiKey: 'test', model: 'test' });
    return page;
}

test('local headings, front matter and plain chapters', () => {
    const chapters = novel.split('书介\n第一章 雨\n正文\n## Chapter 2\n下文', '开篇');
    assert.deepEqual(chapters.map(c => c.content), ['书介', '正文', '下文']);
    assert.equal(novel.split('无标题\n第二段', '开篇')[0].title, '开篇');
});

test('model anchors are lossless across windows and must be unambiguous', async () => {
    const text = '开篇' + '雨'.repeat(12000) + '终章';
    const chapters = await novel.detect(text, (_, block, i) => JSON.stringify({
        starts: [{ anchor: i ? '终章' : '开篇', title: `chapter ${i}` }]
    }));
    assert.equal(chapters.map(c => c.content).join(''), text);
    for (const anchor of ['雨', '不存在', '终章']) {
        await assert.rejects(novel.detect(text, () => JSON.stringify({ starts: [{ anchor, title: '雨' }] })));
    }
});

test('long chapters retain fragment summaries, merge characters and bound history', async () => {
    const chapters = novel.split('开始' + '正文'.repeat(19000) + '结尾', '开篇');
    const result = await novel.analyze(chapters, (_, input, i) => {
        assert.ok(JSON.parse(input).fragments[0].text.length <= 12000);
        return JSON.stringify({ world: '港口', style: '短句', characters: [{ name: '林', desc: '船长' }],
            summaries: [{ id: 1, summary: String(i) }] });
    });
    assert.equal(result.summaries.get(1), '0\n1\n2\n3');
    assert.equal(result.characters.length, 1);
    assert.ok(novel.history(chapters).endsWith('结尾\n'));
    assert.ok(novel.history(chapters).length < 17000);
});

test('setting reanalysis keeps the latest change for each character across batches', async () => {
    const chapters = [{ title: '甲', content: 'a'.repeat(12000) }, { title: '乙', content: 'b'.repeat(12000) }];
    let call = 0;
    const result = await novel.analyze(chapters, () => JSON.stringify({
        world: '港口', style: '短句',
        characters: [{ name: call++ ? '林' : '周', desc: call === 1 ? '船长' : '副手' }],
        summaries: [{ id: 1, summary: '摘要一' }, { id: 2, summary: '摘要二' }]
    }), { world: '旧港', characters: [{ name: '林', desc: '旧设定' }] });
    assert.deepEqual(result.characters, [{ name: '周', desc: '船长' }, { name: '林', desc: '副手' }]);
});

test('setting reanalysis retains same-name details from every batch', async () => {
    const chapters = [{ title: '甲', content: 'a'.repeat(12000) }, { title: '乙', content: 'b'.repeat(12000) }];
    const result = await novel.analyze(chapters, (_, input) => {
        const id = JSON.parse(input).fragments[0].id;
        return JSON.stringify({
            world: '港口', style: '短句',
            characters: [{ name: '林', desc: id === 1 ? '曾是船长' : '现任港务官' }],
            summaries: [{ id, summary: `摘要${id}` }]
        });
    }, { world: '旧港', characters: [{ name: '林', desc: '旧设定' }] });
    assert.deepEqual(result.characters, [{ name: '林', desc: '曾是船长\n现任港务官' }]);
});

test('rewrite follows selected order, passes revised ending and keeps source unchanged', async () => {
    const chapters = ['甲', '乙', '丙'].map(content => ({ content, summary: content, title: content }));
    const plan = await novel.plan(chapters, 2, '改结局', () => JSON.stringify({
        changes: [3, 2, 1].map(id => ({ id, reason: '补伏笔' }))
    }));
    plan.changes[2].selected = false;
    const { drafts } = await novel.rewrite(chapters, plan, '改结局', {}, (_, input, i) => {
        const item = JSON.parse(input);
        if (i) {
            assert.equal(item.before, '新甲');
            assert.equal(item.after, '丙');
        }
        return JSON.stringify({ content: '新' + item.original, summary: '变动' });
    });
    assert.deepEqual(drafts.map(c => c.content), ['新甲', '新乙']);
    assert.equal(chapters[0].content, '甲');
});

test('planning windows and distant rewrites carry explicit clues, not superseded ones', async () => {
    const chapters = Array.from({ length: 8 }, (_, i) => ({
        title: `章${i + 1}`, content: '正文', summary: '前情'.repeat(1500),
        clues: i === 0 ? '原伏笔' : i === 6 ? '邻章的暗号' : '待复核', cluesDirty: i !== 0 && i !== 6
    }));
    let windows = 0;
    const plan = await novel.plan(chapters, 1, '改写', (_, json) => {
        windows++;
        assert.equal(JSON.parse(json).target.clues, '原伏笔');
        return JSON.stringify({ changes: [1, 8].map(id => ({ id, reason: '联动' })) });
    });
    assert.ok(windows > 1);
    await novel.rewrite(chapters, plan, '改写', {}, (_, json) => {
        const input = JSON.parse(json);
        assert.ok(!json.includes('待复核'));
        if (input.current === 8) {
            assert.equal(input.revised[0].clues, '改后暗号');
            assert.ok(!json.includes('原伏笔'));
            assert.equal(input.surrounding.find(c => c.id === 7).clues, '邻章的暗号');
        }
        return JSON.stringify({ content: '新正文', summary: '新摘要', clues: '改后暗号' });
    });
});

test('merging AI cuts uses only original text even after title edits', async () => {
    const text = '  雨停。门开。\n风起。  ';
    const list = await novel.detect(text, () => JSON.stringify({
        starts: ['雨停。', '门开。', '风起。'].map(anchor => ({ anchor, title: '拟定章名' }))
    }));
    list[1].title = '改名';
    novel.merge(list, 2, text);
    novel.merge(list, 1, text);
    assert.equal(list[0].content, text);
    assert.equal(list[0].wordCount, text.length);
});

test('local merging keeps the original heading, not its edited label', () => {
    const text = '第一章 雨\n甲。\n\n第二章 门\n乙。';
    const list = novel.split(text, '');
    list[1].title = '重逢';
    novel.merge(list, 1, text);
    assert.equal(list[0].content.trim(), '甲。\n\n第二章 门\n乙。');
});

test('edited chapter text archives the summary and excludes unreviewed clues', async () => {
    const item = { content: '丢了', title: '钥匙', summary: '已丢失', clues: '门后有船票' };
    novel.updateContent(item, item.content);
    assert.equal(item.summary, '已丢失');
    assert.equal(item.cluesDirty, undefined);
    novel.updateContent(item, '找到了');
    assert.equal(item.previousSummary, '已丢失');
    assert.equal(item.summary, '');
    assert.equal(item.clues, '门后有船票');
    assert.equal(item.cluesDirty, true);
    assert.equal(item.wordCount, 3);
    assert.ok(!novel.history([item]).includes('门后有船票'));
    const plan = await novel.plan([item], 1, '改写', (_, input) => {
        const data = JSON.parse(input);
        assert.ok(!input.includes('已丢失'));
        assert.ok(!input.includes('门后有船票'));
        if (data.fragments) return JSON.stringify({
            style: '短句', world: '', characters: [], summaries: [{ id: 1, summary: '已找到' }]
        });
        assert.equal(data.target.summary, '已找到');
        return JSON.stringify({ changes: [{ id: 1, reason: '改' }] });
    });
    assert.equal(plan.timeline[0].summary, '已找到');
    assert.equal(plan.timeline[0].clues, '');
    novel.updateClues(item, '复核后的伏笔');
    assert.equal(item.cluesDirty, false);
    assert.ok(novel.history([item]).includes('复核后的伏笔'));
});

test('new and restored chapters default to reviewed clue state', () => {
    assert.equal(novel.chapter('雨', '正文', 0, 2).cluesDirty, false);
    const restored = novel.decodeBackup(JSON.stringify({
        format: 'rp-hub-novel', version: 1,
        novel: { title: '旧备份' }, characters: [],
        chapters: [{ title: '雨', content: '正文', clues: '旧伏笔' }]
    }));
    assert.equal(restored.chapters[0].cluesDirty, false);
});

test('library read failures and malformed data cannot be overwritten before a successful retry', async () => {
    let reads = 0, writes = 0;
    const page = createPage(() => { writes++; }, assert.fail, () => {
        if (++reads === 1) throw new Error('read failed');
        if (reads === 2) return { books: 'invalid' };
        return { books: [{ id: 'restored', novel: { title: '原书' }, characters: [], chapters: [] }] };
    });
    for (let i = 0; i < 2; i++) {
        await page.initializeLibrary();
        assert.equal(page.libraryState.value, 'failed');
        assert.equal(await page.saveData(), false);
        assert.equal(writes, 0);
    }
    await page.initializeLibrary();
    assert.equal(page.libraryState.value, 'ready');
    assert.equal(page.novel.value.title, '原书');
    assert.equal(await page.saveData(), true);
    assert.equal(writes, 1);
});

test('replace-all treats substitution characters literally and deleting a chapter clears search results', async () => {
    const page = createPage(() => {});
    page.chapters.value = [novel.chapter('甲', 'a.b.'), novel.chapter('乙', 'c.')];
    page.searchQuery.value = '.';
    page.replaceQuery.value = '$&';
    page.performSearch();
    assert.equal(page.searchResults.value.length, 3);
    page.replaceAll();
    page.executeConfirm();
    await flush();
    assert.deepEqual(page.chapters.value.map(c => c.content), ['a$&b$&', 'c$&']);
    page.searchQuery.value = '$&';
    page.performSearch();
    page.deleteChapter(1);
    page.executeConfirm();
    await flush();
    assert.deepEqual(page.searchResults.value, []);
    assert.doesNotThrow(() => page.jumpToMatch(2));
});

test('failed book switches restore the old book and discard an unsaved new book', async () => {
    const existing = createPage(failWrite);
    await existing.switchBook('next');
    assert.equal(existing.currentBookId.value, 'old');
    assert.equal(existing.novel.value.title, 'old');
    assert.equal(existing.toast.value.type, 'error');

    const fresh = createPage(failWrite);
    const id = fresh.createNewBook();
    await fresh.switchBook(id, true);
    assert.equal(fresh.currentBookId.value, 'old');
    assert.ok(!fresh.books.value.some(book => book.id === id));
});

test('a failed switch cannot discard input in a newly created book', async () => {
    const page = createPage(failWrite);
    const id = page.createNewBook();
    const pending = page.switchBook(id, true);
    page.novel.value.title = '刚输入的书名';
    await pending;
    assert.equal(page.currentBookId.value, id);
    assert.equal(page.novel.value.title, '刚输入的书名');
    assert.ok(page.books.value.some(book => book.id === id));
    assert.equal(page.toast.value.type, 'error');
});

test('next-chapter prompts stay with their own book across switches and rollback', async () => {
    let fail = false;
    const page = createPage(() => { if (fail) failWrite(); });
    page.nextChapterPrompt.value = '原书要求';
    await page.switchBook('next');
    assert.equal(page.nextChapterPrompt.value, '');
    page.nextChapterPrompt.value = '第二本书的要求';
    fail = true;
    await page.switchBook('old');
    assert.equal(page.currentBookId.value, 'next');
    assert.equal(page.nextChapterPrompt.value, '第二本书的要求');
    fail = false;
    await page.switchBook('old');
    assert.equal(page.nextChapterPrompt.value, '原书要求');
});

test('unsaved edits cannot be bypassed by a rewrite, continuation, export or replacement', async () => {
    const page = modelPage(assert.fail);
    page.chapters.value = [novel.chapter('甲', '原文')];
    page.startChapterEdit(0);
    page.chapters.value[0].tempContent = '尚未保存的改稿';
    page.searchQuery.value = '原文';
    page.performSearch();
    page.replaceAll();
    page.replaceCurrentMatch();
    page.openDesk('rewrite');
    page.exportBook();
    await page.startGeneration();
    assert.equal(page.showConfirmModal.value, false);
    assert.equal(page.desk.value.mode, '');
    assert.equal(page.isGenerating.value, false);
    assert.equal(page.currentChapterIndex.value, 0);
    assert.match(page.toast.value.message, /请先保存/);
    assert.equal(page.chapters.value[0].tempContent, '尚未保存的改稿');
    assert.deepEqual(page.downloads, []);
    page.cancelChapterEdit(0);
    page.openDesk('rewrite');
    assert.equal(page.desk.value.mode, 'rewrite');
});

test('a failed import restores its working draft and can retry without duplicating the book', async () => {
    let writes = 0;
    const page = createPage(() => { if (++writes === 2) failWrite(); });
    page.openDesk('import');
    page.desk.value.text = '第一章 雨\n正文内容。';
    page.localSplit();
    await page.runDesk('apply');
    assert.equal(page.currentBookId.value, 'old');
    assert.equal(page.books.value.length, 2);
    assert.equal(page.desk.value.mode, 'import');
    assert.equal(page.desk.value.busy, false);
    assert.match(page.desk.value.error, /未能保存/);
    assert.equal(page.desk.value.list[0].content, '正文内容。');
    await page.runDesk('apply');
    assert.equal(page.desk.value.mode, '');
    assert.equal(page.books.value.length, 3);
    assert.equal(page.chapters.value[0].content, '正文内容。');
});

test('failed save mutations restore their snapshot and successful ones do not', async () => {
    const failed = createPage(failWrite);
    assert.equal(await failed.saveMutation(() => { failed.novel.value.title = 'changed'; }), false);
    assert.equal(failed.novel.value.title, 'old');

    const succeeded = createPage(() => {});
    assert.equal(await succeeded.saveMutation(() => { succeeded.novel.value.title = 'changed'; }), true);
    assert.equal(succeeded.novel.value.title, 'changed');
});

test('failed save mutation preserves changes made while persistence is pending', async () => {
    const page = createPage(failWrite);
    const pending = page.saveMutation(() => page.chapters.value.push(novel.chapter('雨', '正文')));
    page.novel.value.title = 'new input';
    assert.equal(await pending, false);
    assert.equal(page.novel.value.title, 'new input');
    assert.equal(page.chapters.value.length, 1);
});

test('a newer save of identical data survives an earlier write failure', async () => {
    let writes = 0;
    const page = createPage(() => { if (++writes === 1) failWrite(); });
    const pending = page.saveMutation(() => { page.novel.value.title = 'new'; });
    const retry = page.saveData();
    assert.equal(await pending, false);
    assert.equal(await retry, true);
    assert.equal(page.novel.value.title, 'new');
    assert.equal(writes, 2);
});

test('two failed deletes followed by a title edit cannot silently delete a chapter', async () => {
    let attempts = 0, stored;
    const page = createPage((key, value) => {
        if ([2, 3].includes(++attempts)) failWrite();
        stored = value.books[0];
    });
    page.chapters.value = ['甲', '乙'].map(title => novel.chapter(title, '正文'));
    await page.saveData();
    for (let i = 0; i < 2; i++) {
        page.deleteChapter(0);
        page.executeConfirm();
    }
    await flush();
    assert.equal(attempts, 3);
    assert.deepEqual(page.chapters.value.map(c => c.title), ['甲', '乙']);
    page.novel.value.title = '新书名';
    await page.saveData();
    assert.deepEqual(stored.chapters.map(c => c.title), ['甲', '乙']);
});

test('rollback stops at a successful write and survives a failed identical autosave', async () => {
    let attempts = 0;
    const page = createPage(() => { if (++attempts !== 2) failWrite(); });
    const results = await Promise.all([
        ...['A', 'B', 'C'].map(title => page.saveMutation(() => { page.novel.value.title = title; })),
        page.saveData()
    ]);
    assert.deepEqual(results, [false, true, false, false]);
    assert.equal(page.novel.value.title, 'B');
});

test('failed deletes and book switches unwind despite older books missing default fields', async () => {
    for (const create of [true, false]) {
        const page = createPage(failWrite);
        page.chapters.value = ['甲', '乙'].map(title => ({ title, content: '原文' }));
        page.deleteChapter(0);
        page.executeConfirm();
        await page.switchBook(create ? page.createNewBook() : 'next', create);
        assert.equal(page.currentBookId.value, 'old');
        assert.equal(page.books.value.length, 2);
        assert.deepEqual(page.chapters.value.map(c => c.title), ['甲', '乙']);
    }
});

test('comment rollback also works after another failed write restored chapter objects', async () => {
    let reject;
    const page = modelPage(() => ({ content: '[{"content":"新评论"}]' }), () => {
        if (reject) failWrite();
        return new Promise((resolve, fail) => { reject = fail; });
    });
    page.chapters.value = [novel.chapter('甲', '原文')];
    const comments = page.generateChapterComments(0);
    await flush();
    const removal = page.saveMutation(() => page.chapters.value.pop());
    reject(new Error('storage full'));
    await Promise.all([comments, removal]);
    assert.deepEqual(page.chapters.value[0].comments, []);
});

test('local fallback titles follow the destination without touching custom or explicit titles', async () => {
    const page = createPage(() => {});
    page.chapters.value = [novel.chapter('甲', '原文')];
    page.openDesk('import');
    const d = page.desk.value;
    d.text = '无标题段落';
    page.localSplit();
    assert.equal(d.list[0].title, '第1章');
    d.target = 'append';
    page.updateImportTitle();
    assert.equal(d.list[0].title, '第2章');
    Object.assign(d.list[0], { title: '新章', autoTitle: false });
    d.target = 'new';
    page.updateImportTitle();
    assert.equal(d.list[0].title, '新章');
    d.text = '第1章\n原书有标题';
    page.localSplit();
    d.target = 'append';
    page.updateImportTitle();
    await page.runDesk('apply');
    assert.equal(page.chapters.value[1].title, '第1章');
});

test('failed file replacement requires explicit reuse of the previous import preview', async () => {
    const page = createPage(() => {});
    page.openDesk('import');
    const desk = page.desk.value;
    desk.text = '上次原文';
    page.localSplit();
    desk.list[0].title = '自定义标题';
    await page.readSource({ target: { files: [{ name: '空.txt', arrayBuffer: async () => new ArrayBuffer(0) }] } });
    assert.equal(desk.action, '');
    await page.runDesk('apply');
    assert.equal(page.books.value.length, 2);
    assert.equal(desk.list[0].title, '自定义标题');
    await page.readSource({ target: { files: [{ name: '新.txt', arrayBuffer: async () => Buffer.from('新原文') }] } });
    assert.equal(desk.action, '确认导入');
    await page.runDesk('apply');
    assert.equal(page.chapters.value[0].content, '新原文');
});

test('book IDs never collide during same-tick imports and backups inherit only local model choices', async t => {
    t.mock.method(Date, 'now', () => 1234);
    const page = modelPage(assert.fail);
    page.openDesk('import');
    page.desk.value.text = '原文';
    page.desk.value.title = '原书';
    page.localSplit();
    await page.runDesk('apply');
    const sourceId = page.currentBookId.value;
    page.openDesk('style');
    await page.runDesk('apply');
    assert.notEqual(page.currentBookId.value, sourceId);
    assert.equal(page.books.value.find(b => b.id === sourceId).chapters[0].content, '原文');
    await page.restoreBook({ novel: { title: '恢复书' }, chapters: [], characters: [],
        localSettings: { model: '外来模型' } });
    assert.equal(page.settings.value.model, 'test');
    assert.equal(page.novel.value.title, '恢复书');
    assert.equal(new Set(page.books.value.map(b => b.id)).size, 5);
});

test('continuation rejects stale history and only consumes the prompt that was saved', async () => {
    for (const action of ['delete', 'edit', 'fail', 'newPrompt', 'ok']) {
        let finish;
        const page = modelPage(({ stream }) => stream
            ? new Promise(resolve => { finish = resolve; }) : { content: '[]' },
            action === 'fail' ? failWrite : undefined);
        page.chapters.value = [novel.chapter('甲', '原文')];
        page.nextChapterPrompt.value = '当前要求';
        page.startGeneration();
        if (action === 'delete') page.chapters.value.pop();
        if (action === 'edit') page.chapters.value[0].content = '不同的前文';
        if (action === 'newPrompt') page.nextChapterPrompt.value = '新的要求';
        finish({ content: '乙\n新内容' });
        await flush();
        assert.equal(page.isGenerating.value, false);
        if (action === 'delete' || action === 'edit') assert.match(page.alerts[0], /前文已变动/);
        assert.equal(page.chapters.value.some(c => c.content === '新内容'), ['ok', 'newPrompt'].includes(action));
        assert.equal(page.nextChapterPrompt.value, action === 'ok' ? '' : action === 'newPrompt' ? '新的要求' : '当前要求');
    }
});

test('extraction fills gaps but never overwrites pending author clues', async () => {
    for (const clues of [undefined, '', '模型猜测']) {
        let stored;
        const page = modelPage(() => ({ content: JSON.stringify({
            world: '', style: '短句', characters: [],
            summaries: [{ id: 1, summary: '新摘要', clues }, { id: 2, summary: '后续', clues: '新的线索' }]
        }) }), (key, value) => { stored = value.books[0]; });
        page.novel.value.style = '短句';
        const first = novel.chapter('甲', '门前有钥匙。');
        novel.updateClues(first, '钥匙留到第十五章');
        novel.updateContent(first, '门前有钥匙！');
        page.chapters.value = [first, novel.chapter('乙', '后续。')];
        page.openDesk('extract');
        await page.runDesk('apply');
        assert.equal(page.desk.value.mode, '');
        assert.equal(stored.chapters[0].summary, '新摘要');
        assert.equal(stored.chapters[0].clues, '钥匙留到第十五章');
        assert.equal(stored.chapters[0].cluesDirty, true);
        assert.equal(stored.chapters[1].clues, '新的线索');
        assert.doesNotMatch(novel.history(stored.chapters), /第十五章/);
    }
});

test('manual rewrite edits invalidate clues independently of the summary and keep them out of continuity', async () => {
    const inputs = [];
    const responses = [
        { changes: [{ id: 1, reason: '变更' }] },
        { content: '门口藏了钥匙。', summary: '藏钥匙', clues: '门口有钥匙' },
        { issues: [], state: '' }
    ];
    const page = modelPage(({ messages }) => {
        inputs.push(JSON.parse(messages[1].content));
        return { content: JSON.stringify(responses.shift()) };
    });
    page.chapters.value = [{ ...novel.chapter('甲', '门口。'), summary: '门口' }];
    page.openDesk('rewrite');
    const desk = page.desk.value;
    desk.instruction = '改动';
    await page.runDesk('plan');
    await page.runDesk('apply');
    const draft = desk.drafts[0];
    draft.content = '门口只剩水。';
    page.markDraftEdited(draft);
    draft.summary = '只剩水';
    draft.summaryDirty = false;
    assert.equal(draft.cluesDirty, true);
    for (const action of ['check', 'apply']) {
        await page.runDesk(action);
        assert.match(desk.error, /伏笔/);
        assert.equal(page.currentBookId.value, 'old');
    }
    assert.equal(inputs.length, 2);
    page.updateClues(draft, '');
    await page.runDesk('check');
    assert.doesNotMatch(JSON.stringify(inputs[2].outline), /钥匙/);
    await page.runDesk('apply');
    assert.notEqual(page.currentBookId.value, 'old');
    assert.doesNotMatch(novel.history(page.chapters.value), /钥匙/);
});

test('regeneration rejects edits made to chapter notes while a request is pending', async () => {
    for (const field of ['summary', 'clues', 'cluesDirty']) {
        let finish, stored;
        const page = modelPage(() => new Promise(resolve => { finish = resolve; }),
            (key, value) => { stored = value.books[0]; });
        const chapter = { ...novel.chapter('甲', '原文'), summary: '旧摘要', clues: '待确认', cluesDirty: true };
        page.chapters.value = [chapter];
        page.regenerateChapter(0);
        page.executeConfirm();
        chapter[field] = field === 'cluesDirty' ? false : '手动修改';
        await page.saveData();
        finish({ content: '标题\n新正文' });
        await flush();
        assert.match(page.alerts[0], /章节已变动/);
        assert.equal(page.chapters.value[0], chapter);
        assert.equal(stored.chapters[0][field], chapter[field]);
    }
});

test('save requests persist in call order with their own snapshots', async () => {
    const writes = [];
    let finishFirst;
    const harness = createPage((key, value) => {
        writes.push({ key, value });
        if (writes.length === 1) return new Promise(resolve => { finishFirst = resolve; });
        return Promise.resolve();
    });
    const first = harness.saveData();
    harness.novel.value.title = 'second';
    const second = harness.saveData();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes.length, 1);
    assert.equal(writes[0].value.books[0].title, 'old');
    finishFirst();
    assert.equal(await first, true);
    assert.equal(await second, true);
    assert.equal(writes.length, 2);
    assert.equal(writes[1].value.books[0].title, 'second');
});

test('comment save failure does not roll back a chapter added during generation', async () => {
    let resolveModel;
    const modelResult = new Promise(resolve => { resolveModel = resolve; });
    let attempted;
    const page = createPage((key, value) => { attempted = value; failWrite(); }, () => modelResult);
    const { chapters, settings } = page;
    settings.value = { apiUrl: 'test', apiKey: 'test', commentModel: 'test' };
    chapters.value.push({ title: '第一章', content: '正文', comments: [{ content: '原评论' }] });
    const pending = page.generateChapterComments(0);
    chapters.value.push({ title: '第二章', content: '新章节', comments: [] });
    resolveModel({ content: '[{"content":"新评论"}]' });
    await pending;
    assert.equal(attempted.books[0].chapters[0].comments[0].content, '新评论');
    assert.equal(chapters.value.length, 2);
    assert.deepEqual(chapters.value[0].comments, [{ content: '原评论' }]);
    assert.equal(chapters.value[0].isGeneratingComments, false);
});

test('Vue clue editor exposes its update handler to the template', () => {
    assert.match(html, /@change="updateClues\(chapter, chapter\.clues\); saveData\(\)"/);
    assert.equal(createPage(failWrite).updateClues, novel.updateClues);
    assert.doesNotMatch(html, /@change="NovelImport\.updateClues/);
});

test('TXT backup with clues and no summaries restores chapter text unchanged', () => {
    const page = createPage(assert.fail);
    page.chapters.value = [{
        title: '雨', content: '真实章节正文', summary: '', clues: '门后留着船票', cluesDirty: false
    }];
    page.exportBook();
    const restored = page.parseTxtBackup(page.downloads[0].content);
    assert.equal(restored.chapters[0].content, page.chapters.value[0].content);
    assert.equal(restored.chapters[0].clues, page.chapters.value[0].clues);
});

test('character prompts stay bounded and only reviewed TXT clues round-trip', () => {
    const characters = Array.from({ length: 200 }, (_, i) => ({ name: `角色${i}`, desc: '设定'.repeat(30) }));
    const prompt = novel.charactersPrompt(characters, 6000);
    assert.ok(prompt.length <= 6000);
    assert.match(prompt, /其余角色设定已省略/);

    const chapters = [{ clues: '船票埋在箱底' }, { clues: '旧线索', cluesDirty: true }, { clues: '钟声回收' }];
    const encoded = novel.encodeClues(chapters);
    assert.match(encoded, /第 1 章伏笔/);
    assert.deepEqual(novel.decodeClues(encoded.slice(novel.clueSeparator.length).trim()), {
        0: '船票埋在箱底',
        2: '钟声回收'
    });
    assert.ok(!encoded.includes('旧线索'));
});

test('multiple planning windows keep distinct suggestions and threads in the rewrite', async () => {
    const chapters = Array.from({ length: 120 }, () => ({ title: '雨', content: '雨停。', summary: '雨'.repeat(100) }));
    let calls = 0;
    const plan = await novel.plan(chapters, 2, '改变结局', (_, input, i) => {
        if (i > 0) assert.ok(JSON.parse(input).threads.includes('线索0'));
        calls++;
        return JSON.stringify({ threads: '线索' + i, changes: [{ id: 2, reason: '原因' + i }] });
    });
    assert.ok(calls > 1);
    assert.equal(plan.changes.length, 1);
    await novel.rewrite(chapters, plan, '改变结局', {}, (_, input) => {
        const data = JSON.parse(input);
        for (let i = 0; i < calls; i++) {
            assert.ok(data.threads.includes('线索' + i));
            assert.ok(data.changes[0].reason.includes('原因' + i));
        }
        return JSON.stringify({ content: '新正文', summary: '新剧情' });
    });
});

test('100k single chapter is rewritten in bounded, contiguous slices without losing source text', async () => {
    const content = '风起。\n'.repeat(25000);
    const chapters = [{ title: '雨', content, summary: '刮风' }];
    const plan = { timeline: [{ id: 1, title: '雨', summary: '刮风' }], threads: '雨', changes: [{ id: 1, selected: true }] };
    const { drafts: [draft] } = await novel.rewrite(chapters, plan, '', {}, (_, input, i, total) => {
        const data = JSON.parse(input);
        assert.ok(total > 30);
        assert.equal(data.part, i + 1);
        assert.ok(data.original.length <= 3200);
        assert.ok(input.length < 15000);
        if (i) assert.ok(data.before.endsWith('风起。\n'));
        if (i < total - 1) assert.ok(data.after.startsWith('风起。'));
        return JSON.stringify({ content: data.original, summary: '刮风' });
    });
    assert.equal(draft.content, content);
    assert.equal(chapters[0].content, content);
});

test('writing data survives TXT delimiters, multiline samples, CRLF and old backups', () => {
    const novelData = { style: '第一人称\n简短。', sample: '简介/世界观：\n===========================\n负面提示词：\n样文' };
    const text = '书名\n\n简介/世界观：\n海边';
    const backup = '书名\n' + novel.encodeWriting(novelData) + '\n简介/世界观：\n海边';
    assert.deepEqual(novel.decodeWriting(backup.replaceAll('\n', '\r\n')), { text, ...novelData });
    assert.deepEqual(novel.decodeWriting(text), { text });
    assert.equal(novel.encodeWriting({}), '');
});

test('continuity checks use revised summaries, carry state and do not change the plan', async () => {
    const timeline = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, title: '雨', summary: '旧'.repeat(100) }));
    const issues = await novel.checkContinuity({ timeline, threads: '钥匙' }, [{ id: 1, summary: '新情节' }], '改写',
        (_, input, i, total) => {
            const data = JSON.parse(input);
            assert.ok(total > 1);
            if (!i) assert.equal(data.outline[0].summary, '新情节');
            else assert.equal(data.state, '尚未回收');
            assert.equal(data.last, i === total - 1);
            return JSON.stringify({ state: '尚未回收', issues: data.last ? ['钥匙未归还'] : [] });
        });
    assert.deepEqual(issues, ['钥匙未归还']);
    assert.equal(timeline[0].summary, '旧'.repeat(100));
});

test('a failed long rewrite returns no partial draft and cannot update the original', async () => {
    const content = '正文'.repeat(5000);
    const chapters = [{ content, summary: '旧', title: '雨' }];
    const changes = [{ id: 1, selected: true, reason: '改' }];
    const plan = { changes, timeline: [{ id: 1, summary: '旧', title: '雨' }] };
    await assert.rejects(novel.rewrite(chapters, plan, '', {}, (_, input, i) =>
        i ? '{}' : JSON.stringify({ content: '新', summary: '新' })), /第 2 段/);
    assert.equal(chapters[0].content, content);
    await assert.rejects(novel.rewrite(chapters, { ...plan, threads: '长'.repeat(16000) }, '', {}, assert.fail), /精简/);
});

test('TXT restoration treats a rule within prose as text, not a chapter break', () => {
    const rule = '-'.repeat(27);
    const body = `前半段\n${rule}\n后半段`;
    const blocks = novel.splitBackupChapters(`第 1 章 风\n\n${body}\n\n${rule}\n\n第 2 章 雨\n\n结束\n\n${rule}\n`);
    assert.deepEqual(blocks.map(s => s.trim()), [`第 1 章 风\n\n${body}`, '第 2 章 雨\n\n结束']);
});

test('JSON backup is lossless for delimiters and multiline text without leaking providers or UI state', () => {
    const content = '  缩进\n---------------------------\n第 2 章 假标题\n===========================\n角色卡汇总\n  ';
    const book = {
        novel: { title: '海港', sample: content, worldView: content, style: '短句' },
        chapters: [{ title: '风', content, summary: content, clues: '钥匙', cluesDirty: true,
            tempContent: '临时输入', comments: [] }],
        characters: [{ name: '林', desc: content }], wordCountTarget: 4000,
        localSettings: { apiKey: 'provider-data' }
    };
    const backup = novel.encodeBackup(book);
    assert.ok(!backup.includes('provider-data') && !backup.includes('临时输入'));
    const restored = novel.decodeBackup(backup);
    assert.equal(restored.chapters[0].content, content);
    assert.equal(restored.chapters[0].wordCount, content.length);
    assert.equal(restored.chapters[0].clues, '钥匙');
    assert.equal(restored.chapters[0].cluesDirty, true);
    assert.equal(restored.novel.worldView, content);
    assert.equal(restored.characters[0].desc, content);
    assert.equal(restored.wordCountTarget, 4000);
    assert.throws(() => novel.decodeBackup('{"format":"unknown"}'));
    assert.throws(() => novel.decodeBackup('{"format":"rp-hub-novel","version":1}'));
});

test('only accepted world and character updates reach the fork', async () => {
    const world = { worldView: '旧港', style: '短句' };
    const cast = [{ id: 1, name: '林', desc: '从未上船' }];
    const original = [{ title: '海港', content: '林从未上船。', summary: '旧' }];
    const { updates } = await novel.rewrite(original, {
        changes: [{ id: 1, selected: true, reason: '接任' }], timeline: [{ id: 1, title: '海港', summary: '旧' }]
    }, '改变身份', {}, () => JSON.stringify({
        content: '林接任船长。', summary: '林是船长', updates: {
            world: '新港', characters: [{ name: '林', desc: '船长' }, { name: '周', desc: '副手' }]
        }
    }));
    const changes = novel.settingChanges(world, cast, updates, true);
    changes.find(item => item.name === '周').selected = false;
    const meta = { ...world }, fork = structuredClone(cast);
    novel.applySettings(meta, fork, changes);
    assert.deepEqual(fork, [{ id: 1, name: '林', desc: '船长' }]);
    assert.equal(cast[0].desc, '从未上船');
    assert.equal(world.worldView, '旧港');
    assert.equal(meta.worldView, '新港');
    assert.equal(meta.style, '短句');
    const extract = novel.settingChanges(world, cast, updates);
    assert.equal(extract.find(c => c.name === '林').selected, false);
    assert.equal(extract.find(c => c.name === '周').selected, true);
});

test('middle of a long chapter survives planning, review and continuation, including explicit clues', async () => {
    const clue = '中段唯一伏笔';
    const content = '风'.repeat(48000) + clue + '雨'.repeat(52000);
    const chapters = [{ title: '海港', content, summary: '甲'.repeat(7000) + clue + '乙'.repeat(7000) }];
    const planInputs = [];
    const plan = await novel.plan(chapters, 1, '改写', (_, text) => {
        planInputs.push(...JSON.parse(text).outline);
        return JSON.stringify({ changes: [{ id: 1, reason: '改写' }] });
    });
    assert.equal(planInputs.map(o => o.summary).join(''), chapters[0].summary);
    const { drafts } = await novel.rewrite(chapters, plan, '改写', {}, (_, raw) => {
        const { original } = JSON.parse(raw);
        return JSON.stringify({ content: original, summary: original.includes(clue) ? clue : '甲'.repeat(120),
            clues: original.includes(clue) ? '船票' : '' });
    });
    const reviewed = [];
    await novel.checkContinuity(plan, drafts, '改写', (_, text) => {
        reviewed.push(...JSON.parse(text).outline);
        return JSON.stringify({ state: '', issues: [] });
    });
    assert.ok(reviewed.some(o => o.summary.includes(clue)));
    const history = novel.history([{ ...drafts[0], title: '海港' }]);
    assert.ok(history.includes(clue) && history.includes('船票'));
    assert.ok(history.length < 24500);
});
