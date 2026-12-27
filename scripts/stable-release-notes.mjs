import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const TAG_PREFIX = 'momijineko-v';
const TAG_PATTERN = /^momijineko-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-dev)?$/;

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

export const buildStableReleaseNotes = ({
    targetTag,
    prTitle = '',
    prBody = '',
    prNumber = '',
    previousStable = null,
    devReleases = []
}) => {
    const parts = [];
    if (prTitle.trim()) {
        parts.push(`## ${prTitle.trim()}`);
    }

    if (devReleases.length > 0) {
        const rangeLabel = previousStable?.tagName
            ? `自 \`${previousStable.tagName}\` 以来的开发版汇总：`
            : '历史开发版汇总：';
        const lines = ['## 汇总更新日志', '', rangeLabel];
        for (const release of devReleases) {
            const label = release.tagName;
            const entries = extractAnnouncementEntries(release.body);
            lines.push('', `### ${label}`);
            if (entries.length > 0) {
                for (const entry of entries) {
                    lines.push(`- ${entry}`);
                }
            } else if (typeof release.name === 'string' && release.name.trim()) {
                lines.push(`- ${release.name.trim()}`);
            } else {
                lines.push(`- 详见 ${label} 发布记录。`);
            }
        }
        parts.push(lines.join('\n'));
    }

    if (prBody.trim()) {
        parts.push(`## 本次正式版说明\n\n${prBody.trim()}`);
    }

    if (prNumber) {
        parts.push(`Merged into main by pull request #${prNumber}.`);
    }

    return `${parts.join('\n\n')}\n`;
};

const readGhJson = args => JSON.parse(
    execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 })
);

const main = () => {
    const targetTag = process.env.TAG || '';
    const prTitle = process.env.PR_TITLE || '';
    const prBody = process.env.PR_BODY || '';
    const prNumber = process.env.PR_NUMBER || '';

    const listed = readGhJson([
        'release', 'list',
        '--limit', '100',
        '--json', 'tagName,name,isPrerelease,isDraft,publishedAt'
    ]);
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
