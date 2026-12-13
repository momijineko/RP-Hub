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

    function release(version, title, expected, id, upstreamVersion = '2.0.6', body = 'Example $&') {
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
        assert.ok(announcement.includes(body));
        git('tag', `momijineko-v${expected}`);
    }

    release('0.0.0', 'feat(sessions): sessions', '0.1.0', 10228);
    for (const tag of ['2.1.0', '9.9.9', '2.2.0+momijineko', 'momijineko-vinvalid']) git('tag', tag);
    release('0.1.0', 'feat(chat): dice', '0.2.0', 10229);
    release('0.1.0', 'fix: chat', '0.2.1', 10230);
    release('0.3.0', 'fix: sync', '0.3.1', 10231, '2.0.7');
    release('0.3.1', 'Feat(api)!: change', '1.0.0', 10232, '2.0.7');
    release('1.0.0', 'fix: change', '2.0.0', 10233, '2.0.7', 'BREAKING CHANGE: format');
    writeFileSync(pkg, JSON.stringify({ version: '2.0.0' }));
    assert.throws(() => execFileSync(process.execPath, [script], {
        cwd, stdio: 'pipe', env: { ...process.env, PR_TITLE: 'fix: missing baseline', PR_NUMBER: '2' }
    }), /Invalid upstreamVersion/);
});
