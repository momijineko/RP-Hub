import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const REPO_URL = 'https://github.com/momijineko/RP-Hub';
const TAG_PATTERN = /^momijineko-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-dev)?$/;
const CONVENTIONAL_TITLE = /^([a-z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/i;

const SECTION_ORDER = [
    { id: 'breaking', title: '破坏性变更' },
    { id: 'feat', title: '新增功能' },
    { id: 'fix', title: '问题修复' },
    { id: 'perf', title: '性能优化与重构' },
    { id: 'chore', title: '工程与优化' }
];

export const parseReleaseTag = tag => {
    if (typeof tag !== 'string') return null;
    const match = TAG_PATTERN.exec(tag.trim());
    if (!match) return null;
    const major = Number(match[1]);
    const minor = Number(match[2]);
    const patch = Number(match[3]);
    if (major > 9999 || minor > 999 || patch > 999) return null;
    const isDev = Boolean(match[4]);
    const base = major * 1_000_000 + minor * 1_000 + patch;
    const rank = base * 2 + (isDev ? 1 : 2);
    return { tag: tag.trim(), major, minor, patch, isDev, rank };
};

export const parseConventionalTitle = (rawTitle = '', body = '') => {
    const title = String(rawTitle || '').trim().replace(/^##\s+/, '');
    const match = CONVENTIONAL_TITLE.exec(title);
    const hasBreakingBody = /(?:^|\n)BREAKING CHANGE(?::|\s)/i.test(String(body || ''));
    if (!match) {
        return {
            section: hasBreakingBody ? 'breaking' : 'chore',
            scope: '',
            summary: title || '版本更新'
        };
    }
    const type = match[1].toLowerCase();
    const scope = (match[2] || '').trim();
    const isBreaking = Boolean(match[3]) || hasBreakingBody;
    const summary = match[4].trim();
    let section = 'chore';
    if (isBreaking) section = 'breaking';
    else if (type === 'feat') section = 'feat';
    else if (type === 'fix') section = 'fix';
    else if (type === 'perf' || type === 'refactor') section = 'perf';
    return { section, scope, summary };
};

export const extractPrNumber = (body = '', fallback = '') => {
    if (fallback) return String(fallback).replace(/^#/, '').trim();
    const match = /Merged into (?:develop|main) by pull request #(\d+)\.?/i.exec(String(body || ''));
    return match ? match[1] : '';
};

const extractSectionBullets = (text, headingPattern) => {
    const match = headingPattern.exec(text);
    if (!match) return [];
    const slice = text.slice(match.index + match[0].length).split(/^#{1,2}[ \t]+/m, 1)[0].trim();
    if (!slice) return [];
    return slice.split('\n')
        .map(line => line.trim())
        .filter(line => line && !/^#{1,6}\s/.test(line) && !/^Merged into (?:develop|main) by pull request #/i.test(line))
        .map(line => line.replace(/^(?:[-*+]|\d+[.)])\s+/, '').trim())
        .filter(Boolean);
};

export const extractReleaseBullets = body => {
    if (typeof body !== 'string') return [];
    const cleaned = body.replace(/<!--[\s\S]*?-->/g, '').replace(/\r\n?/g, '\n');

    // Prefer dedicated changelog/detail headings when present (never leak ## 验证).
    const detail = extractSectionBullets(cleaned, /^##[ \t]+(?:变更说明|变更内容|原因与改动|改动内容)[ \t]*$/m);
    if (detail.length > 0) return detail;

    // Many historical PRs only wrote ## 更新公告; lift its bullets without the popup heading.
    const announcement = extractSectionBullets(cleaned, /^##[ \t]+更新公告[ \t]*$/m);
    if (announcement.length > 0) return announcement;

    // Fallback: collect non-heading bullets outside ## 验证 / ## 测试 / footer.
    const withoutVerify = cleaned
        .replace(/^##[ \t]+(?:验证|测试)[ \t]*$[\s\S]*?(?=^##[ \t]+|\s*$)/gm, '')
        .replace(/^Merged into (?:develop|main) by pull request #\d+\.?$/gim, '')
        .replace(/^##[ \t]+.*$/gm, '');
    return withoutVerify.split('\n')
        .map(line => line.trim())
        .filter(line => /^[-*+]\s+/.test(line))
        .map(line => line.replace(/^[-*+]\s+/, '').trim())
        .filter(Boolean);
};

export const extractAnnouncementEntries = body => {
    if (typeof body !== 'string') return [];
    const cleaned = body.replace(/<!--[\s\S]*?-->/g, '').replace(/\r\n?/g, '\n');
    const heading = /^##[ \t]+更新公告[ \t]*$/m.exec(cleaned);
    if (!heading) return [];
    const section = cleaned.slice(heading.index + heading[0].length).split(/^#{1,2}[ \t]+/m, 1)[0].trim();
    if (!section) return [];
    return section.split('\n')
        .map(line => line.trim())
        .filter(line => line && !/^#{1,6}\s/.test(line) && /\p{Script=Han}/u.test(line))
        .map(line => line.replace(/^(?:[-*+]|\d+[.)])\s+/, '').replace(/\*\*(.+?)\*\*/g, '$1'));
};

export const selectPreviousDevRelease = (releases, targetTag) => {
    const target = parseReleaseTag(targetTag);
    if (!target || !target.isDev) return null;
    const items = Array.isArray(releases) ? releases : [];
    const previous = items
        .map(release => ({ release, parsed: parseReleaseTag(release?.tagName) }))
        .filter(item => item.parsed && !item.release.isDraft && item.parsed.rank < target.rank)
        .sort((a, b) => b.parsed.rank - a.parsed.rank)[0];
    return previous ? previous.release : null;
};

export const selectDevReleasesSinceLastStable = (releases, targetTag) => {
    const target = parseReleaseTag(targetTag);
    if (!target || target.isDev) {
        throw new Error(`Expected stable release tag, received: ${targetTag}`);
    }
    const items = Array.isArray(releases) ? releases : [];
    const parsed = items
        .map(release => ({ release, parsed: parseReleaseTag(release?.tagName) }))
        .filter(item => item.parsed && !item.release.isDraft);

    const previousStable = parsed
        .filter(item => !item.parsed.isDev && !item.release.isPrerelease && item.parsed.rank < target.rank)
        .sort((a, b) => b.parsed.rank - a.parsed.rank)[0] || null;

    const minRank = previousStable ? previousStable.parsed.rank : -1;
    const devReleases = parsed
        .filter(item => item.parsed.isDev && item.release.isPrerelease && item.parsed.rank > minRank && item.parsed.rank <= target.rank)
        .sort((a, b) => b.parsed.rank - a.parsed.rank)
        .map(item => item.release);

    return {
        previousStable: previousStable ? previousStable.release : null,
        devReleases
    };
};

const formatVersionLabel = tag => tag.replace(/^momijineko-/, '');

const extractDevTitle = release => {
    const body = String(release?.body || '').replace(/\r\n?/g, '\n');
    const headingMatch = /^##[ \t]+(.+)$/m.exec(body);
    if (headingMatch && !/^(?:变更说明|更新公告|验证|原因与改动)$/.test(headingMatch[1].trim())) {
        return headingMatch[1].trim();
    }
    return String(release?.name || release?.tagName || '').trim();
};

export const buildDevReleaseNotes = ({
    targetTag,
    prTitle = '',
    prBody = '',
    prNumber = '',
    previousRelease = null
}) => {
    const versionLabel = formatVersionLabel(targetTag);
    const meta = parseConventionalTitle(prTitle, prBody);
    const sectionTitle = SECTION_ORDER.find(item => item.id === meta.section)?.title || '工程与优化';
    const bullets = extractReleaseBullets(prBody);
    const prSuffix = prNumber ? `（#${prNumber}）` : '';
    const scopePrefix = meta.scope ? `**${meta.scope}**：` : '';

    const parts = [
        `## ${versionLabel} · 开发版`,
        `### ${sectionTitle}\n- ${scopePrefix}${meta.summary}${prSuffix}`
    ];

    if (bullets.length > 0) {
        parts.push(['### 变更内容', ...bullets.map(line => `- ${line}`)].join('\n'));
    }

    if (previousRelease?.tagName) {
        parts.push(`**完整对比**：${REPO_URL}/compare/${previousRelease.tagName}...${targetTag}`);
    }

    return `${parts.join('\n\n')}\n`;
};

export const buildStableReleaseNotes = ({
    targetTag,
    prTitle = '',
    prBody = '',
    prNumber = '',
    previousStable = null,
    devReleases = []
}) => {
    const versionLabel = formatVersionLabel(targetTag);
    const parts = [`## ${versionLabel} · 正式版`];

    if (devReleases.length > 0) {
        const rangeLead = previousStable?.tagName
            ? `自 \`${previousStable.tagName}\` 以来，共汇总 **${devReleases.length} 个开发版**：`
            : `共汇总 **${devReleases.length} 个开发版**：`;
        parts.push(rangeLead);

        const grouped = new Map(SECTION_ORDER.map(item => [item.id, []]));
        const details = [];

        for (const release of devReleases) {
            const devLabel = formatVersionLabel(release.tagName).replace(/^v/, '');
            const rawTitle = extractDevTitle(release);
            const meta = parseConventionalTitle(rawTitle, release.body);
            const num = extractPrNumber(release.body);
            const scopePrefix = meta.scope ? `**${meta.scope}**：` : '';
            const ref = num ? `\`${devLabel}\` · #${num}` : `\`${devLabel}\``;
            grouped.get(meta.section).push(`- ${scopePrefix}${meta.summary}（${ref}）`);

            const bullets = extractReleaseBullets(release.body);
            const detailLines = [`#### ${devLabel}${num ? `（#${num}）` : ''} — ${meta.summary}`];
            if (bullets.length > 0) {
                for (const bullet of bullets) {
                    detailLines.push(`- ${bullet}`);
                }
            }
            details.push(detailLines.join('\n'));
        }

        for (const section of SECTION_ORDER) {
            const items = grouped.get(section.id);
            if (items.length > 0) {
                parts.push([`### ${section.title}`, ...items].join('\n'));
            }
        }

        parts.push([
            '<details>',
            `<summary>展开各开发版完整说明（${devReleases.length} 个版本）</summary>`,
            '',
            details.join('\n\n'),
            '',
            '</details>'
        ].join('\n'));
    } else if (prTitle.trim()) {
        parts.push(`### 发布说明\n- ${prTitle.trim()}${prNumber ? `（#${prNumber}）` : ''}`);
    }

    const cleanPrBody = String(prBody || '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/^##[ \t]+更新公告[ \t]*$[\s\S]*?(?=^##[ \t]+|\s*$)/gm, '')
        .trim();
    if (cleanPrBody) {
        parts.push(`### 本次发布说明\n\n${cleanPrBody}`);
    }

    if (previousStable?.tagName) {
        parts.push(`**完整对比**：${REPO_URL}/compare/${previousStable.tagName}...${targetTag}`);
    } else if (prNumber) {
        parts.push(`关联 PR：#${prNumber}`);
    }

    return `${parts.join('\n\n')}\n`;
};

const condensePopupBullet = (text, maxLen = 64) => {
    const cleaned = String(text || '')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned) return '';
    // Keep the first full Chinese sentence when it's already concise.
    const sentenceEnd = cleaned.search(/[。；;]/);
    let result = sentenceEnd > 0 && sentenceEnd <= maxLen ? cleaned.slice(0, sentenceEnd + 1) : cleaned;
    if (result.length > maxLen) {
        result = `${result.slice(0, maxLen).replace(/[，,、：:(\s]+$/, '')}…`;
    }
    return result;
};

export const buildStablePopupUpdate = ({
    targetTag,
    upstreamVersion = '',
    updateId = 0,
    dateText = '',
    previousStable = null,
    devReleases = []
}) => {
    const version = formatVersionLabel(targetTag).replace(/^v/, '');
    const title = upstreamVersion
        ? `RP-Hub ${upstreamVersion} · 二开 ${version}（正式版）`
        : `二开 ${version}（正式版）`;

    const grouped = new Map(SECTION_ORDER.map(item => [item.id, []]));
    for (const release of devReleases) {
        const rawTitle = extractDevTitle(release);
        const meta = parseConventionalTitle(rawTitle, release.body);
        const summary = meta.summary.trim();
        if (!summary) continue;

        const subBullets = extractAnnouncementEntries(release.body)
            .map(entry => condensePopupBullet(entry))
            .filter(entry => entry && entry !== summary)
            .slice(0, 2);

        const block = [`- **${summary}**`, ...subBullets.map(item => `  - ${item}`)].join('\n');
        grouped.get(meta.section).push(block);
    }

    const lines = [`### ${title}`];
    if (previousStable?.tagName) {
        lines.push('', `自 \`${formatVersionLabel(previousStable.tagName).replace(/^v/, '')}\` 正式版以来的主要更新：`);
    } else if (devReleases.length > 0) {
        lines.push('', '本次正式版主要更新：');
    }

    let hasAnySection = false;
    for (const section of SECTION_ORDER) {
        const items = grouped.get(section.id);
        if (items.length > 0) {
            hasAnySection = true;
            lines.push('', `#### ${section.title}`, ...items);
        }
    }
    if (!hasAnySection) {
        lines.push('', '- 本次正式版已同步最新开发版改动。');
    }

    const resolvedDate = dateText || new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(new Date());
    lines.push('', '完整变更记录请前往 GitHub Release 查看。', '', `#### 更新时间：${resolvedDate}`);

    const safeContent = lines.join('\n').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
    return [
        '// Keep the bundled upstream notice before installing the fork release metadata.',
        'window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;',
        '',
        'window.RPHubLatestUpdate = Object.freeze({',
        `    id: ${updateId},`,
        `    forkVersion: '${version}',`,
        `    title: '${title.replace(/'/g, "\\'")}',`,
        '    content: `',
        safeContent,
        '    `',
        '});',
        ''
    ].join('\n');
};

const readGhJson = args => JSON.parse(
    execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 })
);

const readArgValue = name => {
    const prefix = `--${name}=`;
    const found = process.argv.find(arg => arg.startsWith(prefix));
    return found ? found.slice(prefix.length) : '';
};

const main = () => {
    const mode = readArgValue('mode') || 'release';
    const channel = process.env.CHANNEL || 'main';
    const targetTag = process.env.TAG || '';
    const prTitle = process.env.PR_TITLE || '';
    const prBody = process.env.PR_BODY || '';
    const prNumber = process.env.PR_NUMBER || '';

    const listed = readGhJson([
        'release', 'list',
        '--limit', '100',
        '--json', 'tagName,name,isPrerelease,isDraft,publishedAt'
    ]);

    if (mode === 'popup') {
        const forkUpdatePath = readArgValue('output') || 'assets/js/fork-update.js';
        const existing = readFileSync(forkUpdatePath, 'utf8');
        const idMatch = /id:\s*(\d+)/.exec(existing);
        const updateId = idMatch ? Number(idMatch[1]) : 10000;
        const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
        const { previousStable, devReleases } = selectDevReleasesSinceLastStable(listed, targetTag);
        const enriched = devReleases.map(release => {
            const detail = readGhJson(['release', 'view', release.tagName, '--json', 'tagName,name,body']);
            return {
                tagName: detail.tagName || release.tagName,
                name: detail.name || release.name,
                body: detail.body || ''
            };
        });
        writeFileSync(forkUpdatePath, buildStablePopupUpdate({
            targetTag,
            upstreamVersion: pkg.upstreamVersion || '',
            updateId,
            previousStable,
            devReleases: enriched
        }), 'utf8');
        return;
    }

    if (channel === 'develop') {
        const previousRelease = selectPreviousDevRelease(listed, targetTag);
        process.stdout.write(buildDevReleaseNotes({
            targetTag,
            prTitle,
            prBody,
            prNumber,
            previousRelease
        }));
        return;
    }

    const { previousStable, devReleases } = selectDevReleasesSinceLastStable(listed, targetTag);
    const enriched = devReleases.map(release => {
        const detail = readGhJson(['release', 'view', release.tagName, '--json', 'tagName,name,body']);
        return {
            tagName: detail.tagName || release.tagName,
            name: detail.name || release.name,
            body: detail.body || ''
        };
    });

    process.stdout.write(buildStableReleaseNotes({
        targetTag,
        prTitle,
        prBody,
        prNumber,
        previousStable,
        devReleases: enriched
    }));
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main();
}
