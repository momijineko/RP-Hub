import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const repo = 'N0VI028/JS-Slash-Runner';
const api = `https://api.github.com/repos/${repo}`;
const raw = `https://raw.githubusercontent.com/${repo}`;
const headers = { 'Access-Control-Allow-Origin': '*' };
const hash = value => createHash('sha1').update(value).digest('hex');
const blobId = bytes => hash(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes]));

export async function checkUpdates({ page, vm, wait, boot, inside, ready, noFrames, idle, toggle, mode, pkg, meta, archive, reject }) {
    const license = await readFile(new URL(`../.upstream/helper/${meta.revision}/LICENSE`, import.meta.url));
    const manifest = { js:'dist/index.js', requires:[], minimum_client_version:'1.13.0',
        version:meta.helper, hooks:{ activate:'activateTauriTavernChatSurface' } };
    let revision, treeId, files, tree, requests = 0, damaged = false, unavailable = false;
    function publish(entry, extra = {}, notice = license) {
        files = new Map([
            ['manifest.json', Buffer.from(JSON.stringify({ ...manifest, ...extra }))],
            ['LICENSE', notice], ['dist/index.js', Buffer.from(entry)]
        ]);
        tree = [...files].map(([path, bytes]) => ({ path, type: 'blob', size:bytes.length, sha:blobId(bytes) }));
        treeId = hash(JSON.stringify(tree));
        revision = hash(treeId);
    }
    const handle = async route => {
        const req = route.request(), url = req.url();
        requests++;
        assert.equal(req.method(), 'GET');
        assert.equal(req.frame(), page.mainFrame());
        assert.equal(req.headers().authorization, undefined);
        assert.equal(req.headers().referer, undefined);
        if (unavailable) return route.fulfill({ headers, status:503 });
        if (url === api + '/branches/main') {
            return route.fulfill({ headers, json:{ commit:{ sha:revision, commit:{ tree:{ sha:treeId } } } } });
        }
        if (url === `${api}/git/trees/${treeId}?recursive=1`) {
            return route.fulfill({ headers, json:{ sha:treeId, tree, truncated:false } });
        }
        assert.ok(url.startsWith(`${raw}/${revision}/`));
        const path = url.slice(`${raw}/${revision}/`.length);
        assert.ok(files.has(path));
        const body = Buffer.from(files.get(path));
        if (damaged && path === 'dist/index.js') body[0] ^= 1;
        return route.fulfill({ headers, body });
    };
    const pattern = /^https:\/\/(?:api\.github\.com\/repos|raw\.githubusercontent\.com)\/N0VI028\/JS-Slash-Runner\//;
    await page.route(pattern, handle);
    const state = () => vm(() => JSON.parse(localStorage.rphub_tavern_runtime));
    const keys = () => vm(async () => (await RPHubStorage.readStorageKeys(RPHubStorage.getMainDb()))
        .filter(k => k.includes('tavern_runtime_')).length);
    const previous = await state();
    const check = async expected => {
        await pkg.getByRole('button', { name:'检查原仓库更新' }).click();
        await idle();
        const error = await vm(() => v.tavernHelper.pack.error);
        if (expected) assert.match(error, expected);
        else assert.equal(error, '');
    };
    const regrant = async () => {
        await noFrames();
        assert.equal((await state()).enabled, false);
        await toggle.click();
        await noFrames();
        await mode('增强兼容').click();
        await ready();
    };
    const entry = archive.entry + '\nwindow.remoteEntry = "verified";';
    publish(entry);
    unavailable = true;
    await check(/503/);
    unavailable = false;
    damaged = true;
    await check(/校验失败/);
    damaged = false;
    publish(entry, { minimum_client_version:'9.0.0' });
    await check(/暂不兼容/);
    publish(entry, {}, Buffer.from('changed'));
    await check(/许可已变更/);
    publish('import "./unknown.js";' + entry);
    await check(/自检失败/);
    publish(entry + '\nif (document.title === "") throw Error("fixture");');
    await check(/自检失败/);
    publish(entry + '\n$(() => { window.TavernHelper.triggerSlash = async () => "wrong"; });');
    await check(/自检失败/);
    publish(entry);
    reject(true);
    await check();
    reject(false);
    await vm(() => RPHubStorage.setWritesPaused(true));
    try { await check(/正在恢复备份/); }
    finally { await vm(() => RPHubStorage.setWritesPaused(false)); }
    await vm(async () => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
            if (key === 'rphub_tavern_runtime') throw Error('pointer failure');
            return set.call(this, key, value);
        };
        try { await v.tavernHelper.pack.upstream(); }
        finally { Storage.prototype.setItem = set; }
    });
    assert.match(await vm(() => v.tavernHelper.pack.error), /pointer failure/);
    assert.deepEqual(await state(), previous);
    assert.equal(await keys(), 1);
    assert.equal(await vm(() => v.tavernHelper.active), true);
    assert.equal(await inside(() => getVariables().x), 5);
    console.log('OK repository outage, integrity, host, license, imports, boot, command failure, cancellation and both storage failures');

    await check();
    const updated = await state();
    assert.equal(updated.previous.sha256, meta.sha256);
    assert.equal(updated.meta.revision, revision);
    assert.equal(updated.meta.helper, meta.helper);
    assert.notEqual(updated.id, previous.id);
    await regrant();
    assert.equal(await inside(() => window.remoteEntry), 'verified');
    assert.equal(await vm(() => window.remoteEntry), undefined);
    assert.equal(await keys(), 2);
    const current = await state();
    const beforeCheck = requests;
    await check();
    assert.equal(requests, beforeCheck + 1);
    assert.deepEqual(await state(), current);
    const count = requests;
    await boot();
    await ready();
    assert.equal(requests, count);
    assert.equal(await inside(() => window.remoteEntry), 'verified');
    await vm(() => v.currentView = 'settings');
    assert.equal(await pkg.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await pkg.getByRole('button', { name:/回退至/ }).click();
    await idle();
    assert.equal((await state()).meta.sha256, meta.sha256);
    assert.equal(await keys(), 1);
    await regrant();
    assert.equal(await inside(() => window.remoteEntry), undefined);
    console.log('OK same-version revision, offline reload, no-op check and manual rollback');

    const next = meta.helper.replace(/\d+$/, n => Number(n) + 1);
    publish(entry.replace(`version:\`${meta.helper}\``, `version:\`${next}\``), { version:next });
    await check();
    await regrant();
    assert.equal(await inside(() => getTavernHelperVersion()), next);
    await vm(async () => {
        const key = 'tavern_runtime_' + v.tavernHelper.pack.current.sha256;
        await RPHubStorage.setStoredValue(key, new Blob(['bad cache']));
        await v.tavernHelper.restart();
    });
    await wait(sha => !v.tavernHelper.busy && v.tavernHelper.pack.current.sha256 === sha, meta.sha256);
    assert.equal(await keys(), 1);
    await regrant();
    assert.equal(await inside(() => getTavernHelperVersion()), meta.helper);
    assert.equal(await inside(() => getVariables().x), 5);
    await page.unroute(pattern, handle);
    console.log('OK version update, damaged active cache, verified automatic fallback and reauthorization');
}
