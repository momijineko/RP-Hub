import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildStableReleaseNotes,
    extractAnnouncementEntries,
    parseReleaseTag,
    selectDevReleasesSinceLastStable
} from './stable-release-notes.mjs';

test('parseReleaseTag parses stable and dev fork tags and ranks stable above same-version dev', () => {
    const dev = parseReleaseTag('momijineko-v0.9.2-dev');
    const stable = parseReleaseTag('momijineko-v0.9.2');
    assert.ok(dev && stable);
    assert.equal(dev.isDev, true);
    assert.equal(stable.isDev, false);
    assert.ok(stable.rank > dev.rank);
    assert.equal(parseReleaseTag('v0.9.2'), null);
    assert.equal(parseReleaseTag('momijineko-v0.09.2'), null);
    assert.equal(parseReleaseTag('momijineko-v10000.0.0'), null);
});

test('extractAnnouncementEntries reads Chinese bullet entries and strips comments', () => {
    const body = [
        '## 变更说明',
        '- 内部重构',
        '## 更新公告',
        '<!-- comment -->',
        '- **修复** 安卓顶部状态栏遮挡问题。',
        '- English only line',
        '* 新增更新检查通道设置。',
        '## 验证',
        '- 测试通过'
    ].join('\n');
    assert.deepEqual(extractAnnouncementEntries(body), [
        '修复 安卓顶部状态栏遮挡问题。',
        '新增更新检查通道设置。'
    ]);
    assert.deepEqual(extractAnnouncementEntries('no heading'), []);
});

test('selectDevReleasesSinceLastStable collects dev prereleases between previous stable and target', () => {
    const releases = [
        { tagName: 'momijineko-v0.9.3-dev', isPrerelease: true, isDraft: false },
        { tagName: 'momijineko-v0.9.2-dev', isPrerelease: true, isDraft: false },
        { tagName: 'momijineko-v0.9.1-dev', isPrerelease: true, isDraft: false },
        { tagName: 'momijineko-v0.9.1-beta', isPrerelease: true, isDraft: false },
        { tagName: 'momijineko-v0.9.0-draft-dev', isPrerelease: true, isDraft: true },
        { tagName: 'momijineko-v0.9.0', isPrerelease: false, isDraft: false },
        { tagName: 'momijineko-v0.8.9-dev', isPrerelease: true, isDraft: false },
        { tagName: 'v2.0.7', isPrerelease: false, isDraft: false }
    ];
    const { previousStable, devReleases } = selectDevReleasesSinceLastStable(releases, 'momijineko-v0.9.2');
    assert.equal(previousStable?.tagName, 'momijineko-v0.9.0');
    assert.deepEqual(devReleases.map(item => item.tagName), [
        'momijineko-v0.9.2-dev',
        'momijineko-v0.9.1-dev'
    ]);
});

test('selectDevReleasesSinceLastStable handles first stable release with no previous stable', () => {
    const releases = [
        { tagName: 'momijineko-v0.1.0-dev', isPrerelease: true, isDraft: false },
        { tagName: 'momijineko-v0.0.9-dev', isPrerelease: true, isDraft: false }
    ];
    const { previousStable, devReleases } = selectDevReleasesSinceLastStable(releases, 'momijineko-v0.1.0');
    assert.equal(previousStable, null);
    assert.deepEqual(devReleases.map(item => item.tagName), [
        'momijineko-v0.1.0-dev',
        'momijineko-v0.0.9-dev'
    ]);
});

test('buildStableReleaseNotes renders aggregated dev announcements and fallback title', () => {
    const notes = buildStableReleaseNotes({
        targetTag: 'momijineko-v0.9.2',
        prTitle: 'chore(release): publish v0.9.2',
        prBody: '确认稳定，合并发布。',
        prNumber: '20',
        previousStable: { tagName: 'momijineko-v0.9.0' },
        devReleases: [
            {
                tagName: 'momijineko-v0.9.2-dev',
                name: 'RP-Hub 2.0.7 · 二开 0.9.2-dev · 开发版',
                body: '## 更新公告\n- 新增原生更新检查。'
            },
            {
                tagName: 'momijineko-v0.9.1-dev',
                name: 'RP-Hub 2.0.7 · 二开 0.9.1-dev · 开发版',
                body: '仅有英文说明'
            }
        ]
    });
    assert.match(notes, /## 汇总更新日志/);
    assert.match(notes, /自 `momijineko-v0\.9\.0` 以来的开发版汇总：/);
    assert.match(notes, /### momijineko-v0\.9\.2-dev\n- 新增原生更新检查。/);
    assert.match(notes, /### momijineko-v0\.9\.1-dev\n- RP-Hub 2\.0\.7 · 二开 0\.9\.1-dev · 开发版/);
    assert.match(notes, /## 本次正式版说明\n\n确认稳定，合并发布。/);
    assert.match(notes, /Merged into main by pull request #20\./);
});
