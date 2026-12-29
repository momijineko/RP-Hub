import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const script = fileURLToPath(new URL('./release-from-pr.mjs', import.meta.url));

test('signed APK upgrades from legacy to development to stable releases', t => {
    const cwd = mkdtempSync(join(tmpdir(), 'rp-hub-android-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const app = join(cwd, 'mobile/android/app');
    mkdirSync(app, { recursive: true });
    const gradle = join(app, 'build.gradle');
    const encoder = fileURLToPath(new URL('../mobile/android-version.mjs', import.meta.url));
    function encode(version, name) {
        writeFileSync(join(cwd, 'package.json'), JSON.stringify({ version }));
        writeFileSync(gradle, 'versionCode 1\nversionName "1.0"\n');
        execFileSync(process.execPath, [encoder, cwd, name], { stdio: 'pipe' });
        const result = readFileSync(gradle, 'utf8');
        assert.ok(result.includes(`versionName "${name}"`));
        return Number(result.match(/versionCode (\d+)/)[1]);
    }
    const legacy = encode('0.4.0', '0.4.0');
    const dev = encode('0.4.1', '0.4.1-dev');
    const stable = encode('0.4.1', '0.4.1');
    assert.equal(legacy, 4001);
    assert.ok(legacy < dev && dev < stable && stable < encode('0.4.2', '0.4.2-dev'));
    assert.throws(() => encode('0.4.2', '0.4.1-dev'));
});

test('fork releases advance independently of upstream tags', t => {
    const cwd = mkdtempSync(join(tmpdir(), 'rp-hub-release-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const git = (...args) => execFileSync('git', args, { cwd });
    git('init', '--quiet');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com',
        'commit', '--quiet', '--allow-empty', '--no-gpg-sign', '-m', 'fixture');
    mkdirSync(join(cwd, 'assets/js'), { recursive: true });
    const upstream = join(cwd, 'assets/js/built-in-content.js');
    const original = "window.RPHubLatestUpdate = Object.freeze({ id: 10226, title: '网站公告', content: `原版内容` });";
    writeFileSync(upstream, original);
    const source = join(cwd, 'assets/js/fork-update.js');
    const pkg = join(cwd, 'package.json');
    writeFileSync(source, readFileSync(new URL('../assets/js/fork-update.js', import.meta.url), 'utf8')
        .replace(/id: \d+,/, 'id: 10227,'));

    function release(version, title, expected, id, upstreamVersion = '2.0.6', body = '') {
        writeFileSync(pkg, JSON.stringify({ version, upstreamVersion }));
        execFileSync(process.execPath, [script], {
            cwd,
            env: { ...process.env, PR_TITLE: title, PR_NUMBER: '2', PR_BODY: body }
        });
        assert.equal(JSON.parse(readFileSync(pkg, 'utf8')).version, expected);
        const announcement = readFileSync(source, 'utf8');
        assert.equal(readFileSync(upstream, 'utf8'), original);
        const window = {};
        runInNewContext(`${original}\n${announcement}`, { window });
        assert.equal(window.RPHubUpstreamUpdate.content, '原版内容');
        assert.equal(window.RPHubLatestUpdate.forkVersion, expected);
        const content = window.RPHubLatestUpdate.content.trim();
        assert.ok(content.startsWith(`### RP-Hub ${upstreamVersion} · 二开 ${expected}\n\n- `));
        assert.match(content, /\n\n#### 更新时间：\d{4}\/\d{2}\/\d{2}$/);
        assert.ok(announcement.includes(`id: ${id},`));
        assert.ok(announcement.includes(`forkVersion: '${expected}'`));
        assert.equal(JSON.parse(readFileSync(pkg, 'utf8')).upstreamVersion, upstreamVersion);
        assert.ok(announcement.includes(`title: 'RP-Hub ${upstreamVersion} · 二开 ${expected}'`));
        git('tag', `momijineko-v${expected}-dev`);
        return announcement;
    }

    const fallback = release('0.0.0', 'feat(sessions): sessions', '0.1.0', 10228, '2.0.6',
        '## Summary\n- Add independent sessions.\n## Validation\n- Passed.');
    assert.match(fallback, /版本说明/);
    assert.doesNotMatch(fallback, /Summary|sessions|Validation/);
    for (const tag of ['2.1.0', '9.9.9', '2.2.0+momijineko', 'momijineko-vinvalid', 'momijineko-v0.1.0']) git('tag', tag);
    const notes = release('0.1.0', 'feat(chat): dice', '0.2.0', 10229, '2.0.6',
        '## Summary\r\n技术说明\r\n## 更新公告\r\n<!-- 填写说明 -->\r\n### 安科\r\n- **掷骰**决定剧情。$&\r\n新增回复建议\r\n## Validation\r\n测试通过');
    assert.match(notes, /\n- 掷骰决定剧情。\$&\n- 新增回复建议\n/);
    assert.doesNotMatch(notes, /### 安科|技术说明|填写说明|Validation|测试通过/);
    const fromTitle = release('0.1.0', 'fix(chat): 修复聊天滚动', '0.2.1', 10230, '2.0.6',
        '## 更新公告\n<!-- 填写说明 -->\n## 开发说明\n技术说明');
    assert.match(fromTitle, /修复聊天滚动/);
    assert.doesNotMatch(fromTitle, /fix\(chat\)|填写说明|技术说明/);
    git('tag', 'momijineko-v0.3.0');
    release('0.2.1', 'fix: sync', '0.3.1', 10231, '2.0.7');
    release('0.3.1', 'Feat(api)!: change', '1.0.0', 10232, '2.0.7');
    const breaking = release('1.0.0', 'fix: change', '2.0.0', 10233, '2.0.7',
        '## 更新公告\n请先备份数据。\n## 开发说明\nBREAKING CHANGE: format');
    assert.match(breaking, /请先备份数据/);
    assert.doesNotMatch(breaking, /BREAKING CHANGE/);
    git('add', 'package.json', 'assets/js/fork-update.js');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com',
        'commit', '--quiet', '--no-gpg-sign', '-m', 'base');
    const env = { ...process.env, RELEASE_BASE: 'HEAD', PR_TITLE: 'fix: 修复打包', PR_NUMBER: '3', PR_BODY: '' };
    const prepare = (...args) => execFileSync(process.execPath, [script, ...args], { cwd, env, stdio: 'pipe' });
    assert.throws(() => prepare('--check'));
    prepare();
    prepare();
    writeFileSync(source, readFileSync(source, 'utf8').replace(/\r?\n/g, '\r\n'));
    prepare('--check');
    assert.equal(JSON.parse(readFileSync(pkg, 'utf8')).version, '2.0.1');
    assert.match(readFileSync(source, 'utf8'), /id: 10234,/);
    env.PR_TITLE = 'feat: 新功能';
    assert.throws(() => prepare('--check'));
    writeFileSync(pkg, JSON.stringify({ version: '2.0.0' }));
    assert.throws(() => execFileSync(process.execPath, [script], {
        cwd, stdio: 'pipe', env: { ...process.env, PR_TITLE: 'fix: missing baseline', PR_NUMBER: '2' }
    }), /Invalid upstreamVersion/);
});
