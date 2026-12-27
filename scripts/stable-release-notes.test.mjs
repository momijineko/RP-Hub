import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildDevReleaseNotes,
    buildStablePopupUpdate,
    buildStableReleaseNotes,
    extractAnnouncementEntries,
    extractDevMetadata,
    extractReleaseBullets,
    parseConventionalTitle,
    parseReleaseTag,
    selectDevReleasesSinceLastStable,
    selectPreviousDevRelease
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

test('parseConventionalTitle classifies feat, fix, perf, chore, and breaking titles', () => {
    assert.deepEqual(parseConventionalTitle('fix(mobile): 修复状态栏适配'), {
        section: 'fix',
        scope: 'mobile',
        summary: '修复状态栏适配'
    });
    assert.equal(parseConventionalTitle('feat: 支持 ZIP 备份').section, 'feat');
    assert.equal(parseConventionalTitle('feat!: 重写存储结构').section, 'breaking');
    assert.equal(parseConventionalTitle('refactor(api): 清理接口').section, 'perf');
    assert.equal(parseConventionalTitle('chore(ci): 更新检查').section, 'chore');
});

test('extractReleaseBullets prefers detail headings and never leaks verify sections', () => {
    const withDetails = [
        '## 更新公告',
        '- 给弹窗看的短说明。',
        '## 原因与改动',
        '- 增加 viewport-fit=cover。',
        '- 兼容 --safe-area-inset-top。',
        '## 验证',
        '- 测试通过。'
    ].join('\n');
    assert.deepEqual(extractReleaseBullets(withDetails), [
        '增加 viewport-fit=cover。',
        '兼容 --safe-area-inset-top。'
    ]);

    const announcementOnly = [
        '## feat: 支持 NAI 画风预设',
        '## 更新公告',
        '- 新增一键填入预设。',
        'Merged into develop by pull request #14.'
    ].join('\n');
    assert.deepEqual(extractReleaseBullets(announcementOnly), [
        '新增一键填入预设。'
    ]);
});

test('extractAnnouncementEntries keeps popup bullet parsing compatible', () => {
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
});

test('selectPreviousDevRelease and selectDevReleasesSinceLastStable pick expected ranges', () => {
    const releases = [
        { tagName: 'momijineko-v0.9.3-dev', isPrerelease: true, isDraft: false },
        { tagName: 'momijineko-v0.9.2-dev', isPrerelease: true, isDraft: false },
        { tagName: 'momijineko-v0.9.1-dev', isPrerelease: true, isDraft: false },
        { tagName: 'momijineko-v0.9.0-draft-dev', isPrerelease: true, isDraft: true },
        { tagName: 'momijineko-v0.9.0', isPrerelease: false, isDraft: false },
        { tagName: 'momijineko-v0.8.9-dev', isPrerelease: true, isDraft: false },
        { tagName: 'v2.0.7', isPrerelease: false, isDraft: false }
    ];
    assert.equal(selectPreviousDevRelease(releases, 'momijineko-v0.9.2-dev')?.tagName, 'momijineko-v0.9.1-dev');

    const { previousStable, devReleases } = selectDevReleasesSinceLastStable(releases, 'momijineko-v0.9.2');
    assert.equal(previousStable?.tagName, 'momijineko-v0.9.0');
    assert.deepEqual(devReleases.map(item => item.tagName), [
        'momijineko-v0.9.2-dev',
        'momijineko-v0.9.1-dev'
    ]);
});

test('buildDevReleaseNotes renders clean typed dev notes without popup headings', () => {
    const notes = buildDevReleaseNotes({
        targetTag: 'momijineko-v0.9.1-dev',
        prTitle: 'fix(mobile): 修复安卓顶部状态栏与聊天头部适配',
        prBody: [
            '## 更新公告',
            '- 修复安卓顶部截断问题。',
            '## 原因与改动',
            '- 为 viewport 增加 viewport-fit=cover。',
            '## 验证',
            '- npm run build --prefix mobile'
        ].join('\n'),
        prNumber: '15',
        previousRelease: { tagName: 'momijineko-v0.9.0-dev' }
    });
    assert.match(notes, /## v0\.9\.1-dev · 开发版/);
    assert.match(notes, /### 问题修复\n- \*\*mobile\*\*：修复安卓顶部状态栏与聊天头部适配（#15）/);
    assert.match(notes, /### 变更内容\n- 为 viewport 增加 viewport-fit=cover。/);
    assert.doesNotMatch(notes, /## 更新公告/);
    assert.doesNotMatch(notes, /## 验证/);
    assert.match(notes, /compare\/momijineko-v0\.9\.0-dev\.\.\.momijineko-v0\.9\.1-dev/);
});

test('buildStableReleaseNotes groups by type with collapsible details and compare link', () => {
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
                body: '## chore(mobile): 增加原生更新检查\n\n## 更新公告\n- 新增原生更新检查。\n\nMerged into develop by pull request #16.'
            },
            {
                tagName: 'momijineko-v0.9.1-dev',
                name: 'RP-Hub 2.0.7 · 二开 0.9.1-dev · 开发版',
                body: '## fix(mobile): 修复状态栏适配\n\n## 原因与改动\n- 增加 viewport-fit=cover。\n\nMerged into develop by pull request #15.'
            }
        ]
    });
    assert.match(notes, /## v0\.9\.2 · 正式版/);
    assert.match(notes, /共汇总 \*\*2 个开发版\*\*/);
    assert.match(notes, /### 问题修复\n- \*\*mobile\*\*：修复状态栏适配（`0\.9\.1-dev` · #15）/);
    assert.match(notes, /### 工程与优化\n- \*\*mobile\*\*：增加原生更新检查（`0\.9\.2-dev` · #16）/);
    assert.match(notes, /<details>\n<summary>展开各开发版完整说明（2 个版本）<\/summary>/);
    assert.match(notes, /#### 0\.9\.1-dev（#15） — 修复状态栏适配\n- 增加 viewport-fit=cover。/);
    assert.match(notes, /### 本次发布说明\n\n确认稳定，合并发布。/);
    assert.match(notes, /compare\/momijineko-v0\.9\.0\.\.\.momijineko-v0\.9\.2/);
    assert.match(notes, /关联 PR：#20/);
});

test('buildStablePopupUpdate produces user-friendly categorized popup distinct from GitHub Release notes', () => {
    const js = buildStablePopupUpdate({
        targetTag: 'momijineko-v0.9.2',
        upstreamVersion: '2.0.7',
        updateId: 10241,
        dateText: '2026/12/27',
        previousStable: { tagName: 'momijineko-v0.9.0' },
        devReleases: [
            {
                tagName: 'momijineko-v0.9.2-dev',
                name: 'RP-Hub 2.0.7 · 二开 0.9.2-dev · 开发版',
                body: '## chore(mobile): 增加原生更新检查\n\n## 更新公告\n- 安卓新增后台更新提醒。\n\nMerged into develop by pull request #16.'
            },
            {
                tagName: 'momijineko-v0.9.1-dev',
                name: 'RP-Hub 2.0.7 · 二开 0.9.1-dev · 开发版',
                body: '## fix(mobile): 修复状态栏适配\n\n## 更新公告\n- 修复顶部状态栏遮挡，兼容 \\negative_prompt。\n\n## 原因与改动\n- 技术细节不应出现在弹窗。\n\nMerged into develop by pull request #15.'
            }
        ]
    });
    assert.match(js, /id: 10241,/);
    assert.match(js, /forkVersion: '0\.9\.2',/);
    assert.match(js, /RP-Hub 2\.0\.7 · 二开 0\.9\.2（正式版）/);
    assert.match(js, /自 \\`0\.9\.0\\` 正式版以来的主要更新：/);
    assert.match(js, /#### 问题修复\n- \*\*修复状态栏适配\*\*\n  - 修复顶部状态栏遮挡，兼容 \\\\negative_prompt。/);
    assert.match(js, /#### 工程与优化\n- \*\*增加原生更新检查\*\*\n  - 安卓新增后台更新提醒。/);
    assert.match(js, /完整变更记录请前往 GitHub Release 查看。/);
    assert.doesNotMatch(js, /…|#15|#16|<details>|compare\/|技术细节不应出现在弹窗/);
    assert.match(js, /#### 更新时间：2026\/12\/27/);
});

test('stable aggregation round-trips dev releases produced by buildDevReleaseNotes', () => {
    const devBody = buildDevReleaseNotes({
        targetTag: 'momijineko-v0.9.3-dev',
        prTitle: 'fix(mobile): 修复通知权限状态刷新',
        prBody: [
            '## 变更说明',
            '- 回到前台时自动刷新 POST_NOTIFICATIONS 状态。',
            '## 更新公告',
            '- 修复通知权限状态刷新问题，支持 \\negative_prompt 等转义文本。'
        ].join('\n'),
        prNumber: '19',
        previousRelease: { tagName: 'momijineko-v0.9.2-dev' }
    });
    const devRelease = {
        tagName: 'momijineko-v0.9.3-dev',
        name: 'RP-Hub 2.0.7 · 二开 0.9.3-dev · 开发版',
        body: devBody
    };
    assert.deepEqual(extractDevMetadata(devRelease), {
        section: 'fix',
        scope: 'mobile',
        summary: '修复通知权限状态刷新',
        prNumber: '19'
    });
    const stableNotes = buildStableReleaseNotes({
        targetTag: 'momijineko-v0.9.3',
        previousStable: { tagName: 'momijineko-v0.9.0' },
        devReleases: [devRelease]
    });
    assert.match(stableNotes, /### 问题修复\n- \*\*mobile\*\*：修复通知权限状态刷新（`0\.9\.3-dev` · #19）/);
    assert.match(stableNotes, /#### 0\.9\.3-dev（#19） — 修复通知权限状态刷新\n- 回到前台时自动刷新 POST_NOTIFICATIONS 状态。/);
    assert.doesNotMatch(stableNotes, /v0\.9\.3-dev · 开发版（/);
    assert.doesNotMatch(stableNotes, /- \*\*完整对比\*\*：/);

    const popup = buildStablePopupUpdate({
        targetTag: 'momijineko-v0.9.3',
        upstreamVersion: '2.0.7',
        updateId: 10242,
        dateText: '2026/12/27',
        previousStable: { tagName: 'momijineko-v0.9.0' },
        devReleases: [devRelease]
    });
    assert.match(popup, /#### 问题修复\n- \*\*修复通知权限状态刷新\*\*\n  - 回到前台时自动刷新 POST_NOTIFICATIONS 状态。/);
    assert.doesNotMatch(popup, /v0\.9\.3-dev · 开发版/);
});
