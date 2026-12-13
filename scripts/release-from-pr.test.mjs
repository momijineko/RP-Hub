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

    function release(version, title, expected, id) {
        writeFileSync(pkg, JSON.stringify({ version }));
        execFileSync(process.execPath, [script], {
            cwd,
            env: { ...process.env, PR_TITLE: title, PR_NUMBER: '2', PR_BODY: 'Example $&' }
        });
        assert.equal(JSON.parse(readFileSync(pkg, 'utf8')).version, expected);
        const announcement = readFileSync(source, 'utf8');
        assert.ok(announcement.includes(`id: ${id},`));
        assert.ok(announcement.includes(`title: 'RP-Hub ${expected}'`));
        assert.ok(announcement.includes('Example $&'));
        git('tag', expected);
    }

    release('2.1.0', 'fix: migrate', '2.1.1+momijineko', 10228);
    for (const tag of ['2.1.0', '2.2.0', '9.9.9', '10.0.0+other']) git('tag', tag);
    release('2.1.1+momijineko', 'feat(chat): dice', '2.2.0+momijineko', 10229);
    release('2.1.0+momijineko', 'fix: chat', '2.2.1+momijineko', 10230);
    release('2.3.0+momijineko', 'fix: sync', '2.3.1+momijineko', 10231);
    release('2.3.1+momijineko', 'Feat(api)!: change', '3.0.0+momijineko', 10232);
});
