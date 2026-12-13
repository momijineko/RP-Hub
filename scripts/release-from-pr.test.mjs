import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./release-from-pr.mjs', import.meta.url));

test('fork releases advance independently of upstream tags', t => {
    const cwd = mkdtempSync(join(tmpdir(), 'rp-hub-release-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const git = (...args) => execFileSync('git', args, { cwd });
    git('init', '--quiet');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com',
        'commit', '--quiet', '--allow-empty', '--no-gpg-sign', '-m', 'fixture');
    mkdirSync(join(cwd, 'assets/js'), { recursive: true });
    const source = join(cwd, 'assets/js/built-in-content.js');
    const pkg = join(cwd, 'package.json');
    writeFileSync(source, "window.RPHubLatestUpdate = Object.freeze({ id: 10227, title: 'RP-Hub 2.1.0', content: `old` });");

    function release(version, title, expected, id, upstreamVersion = '2.0.6', body = '') {
        writeFileSync(pkg, JSON.stringify({ version, upstreamVersion }));
        execFileSync(process.execPath, [script], {
            cwd,
            env: { ...process.env, PR_TITLE: title, PR_NUMBER: '2', PR_BODY: body }
        });
        assert.equal(JSON.parse(readFileSync(pkg, 'utf8')).version, expected);
        const announcement = readFileSync(source, 'utf8');
        assert.ok(announcement.includes(`id: ${id},`));
        assert.ok(announcement.includes(`forkVersion: '${expected}'`));
        assert.equal(JSON.parse(readFileSync(pkg, 'utf8')).upstreamVersion, upstreamVersion);
        assert.ok(announcement.includes(`title: 'RP-Hub ${upstreamVersion} · 二开 ${expected}'`));
        git('tag', `momijineko-v${expected}`);
        return announcement;
    }

    const fallback = release('0.0.0', 'feat(sessions): sessions', '0.1.0', 10228, '2.0.6',
        '## Summary\n- Add independent sessions.\n## Validation\n- Passed.');
    assert.match(fallback, /版本说明/);
    assert.doesNotMatch(fallback, /Summary|sessions|Validation/);
    for (const tag of ['2.1.0', '9.9.9', '2.2.0+momijineko', 'momijineko-vinvalid']) git('tag', tag);
    const notes = release('0.1.0', 'feat(chat): dice', '0.2.0', 10229, '2.0.6',
        '## Summary\r\n技术说明\r\n## 更新公告\r\n<!-- 填写说明 -->\r\n### 安科\r\n- 掷骰决定剧情。$&\r\n## Validation\r\n测试通过');
    assert.match(notes, /### 安科\n- 掷骰决定剧情。\$&/);
    assert.doesNotMatch(notes, /技术说明|填写说明|Validation|测试通过/);
    const fromTitle = release('0.1.0', 'fix(chat): 修复聊天滚动', '0.2.1', 10230, '2.0.6',
        '## 更新公告\n<!-- 填写说明 -->\n## 开发说明\n技术说明');
    assert.match(fromTitle, /修复聊天滚动/);
    assert.doesNotMatch(fromTitle, /fix\(chat\)|填写说明|技术说明/);
    release('0.3.0', 'fix: sync', '0.3.1', 10231, '2.0.7');
    release('0.3.1', 'Feat(api)!: change', '1.0.0', 10232, '2.0.7');
    const breaking = release('1.0.0', 'fix: change', '2.0.0', 10233, '2.0.7',
        '## 更新公告\n请先备份数据。\n## 开发说明\nBREAKING CHANGE: format');
    assert.match(breaking, /请先备份数据/);
    assert.doesNotMatch(breaking, /BREAKING CHANGE/);
    writeFileSync(pkg, JSON.stringify({ version: '2.0.0' }));
    assert.throws(() => execFileSync(process.execPath, [script], {
        cwd, stdio: 'pipe', env: { ...process.env, PR_TITLE: 'fix: missing baseline', PR_NUMBER: '2' }
    }), /Invalid upstreamVersion/);
});
