import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';

const title = process.env.PR_TITLE?.trim();
const body = process.env.PR_BODY?.trim() || '';
const pullRequestNumber = process.env.PR_NUMBER?.trim();

if (!title || !pullRequestNumber) {
    throw new Error('PR_TITLE and PR_NUMBER are required.');
}

const packagePath = 'package.json';
const packageJson = JSON.parse(await readFile(packagePath, 'utf8'));
const tagPrefix = 'momijineko-v';
const numericVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const base = process.env.RELEASE_BASE;
const fromBase = path => execFileSync('git', ['show', `${base}:${path}`], { encoding: 'utf8' });
const currentPackageVersion = base ? JSON.parse(fromBase(packagePath)).version : packageJson.version;
if (!numericVersion.test(currentPackageVersion)) {
    throw new Error(`Invalid package.json version: ${packageJson.version}`);
}
if (!numericVersion.test(packageJson.upstreamVersion)) {
    throw new Error(`Invalid upstreamVersion: ${packageJson.upstreamVersion}`);
}

// Upstream tags have an independent history, even when they have higher version numbers.
const tags = execFileSync('git', ['tag', '--list', `${tagPrefix}*`], { encoding: 'utf8' })
    .split(/\r?\n/)
    .map(tag => tag.slice(tagPrefix.length).replace(/-dev$/, ''))
    .filter(tag => numericVersion.test(tag))
    .sort((left, right) => compareVersions(right, left));

const latestVersion = tags.length && compareVersions(tags[0], currentPackageVersion) > 0
    ? tags[0]
    : currentPackageVersion;
const [major, minor, patch] = latestVersion.split('.').map(Number);
const breaking = /(?:^|\n)BREAKING CHANGE(?::|\s)/i.test(body) || /^[a-z]+(?:\([^)]*\))?!:/i.test(title);
const kind = title.match(/^([a-z]+)(?:\([^)]*\))?!?:/i)?.[1]?.toLowerCase();
const isFeature = kind === 'feat';
const [nextMajor, nextMinor, nextPatch] = breaking
    ? [major + 1, 0, 0]
    : isFeature
        ? [major, minor + 1, 0]
        : [major, minor, patch + 1];
const version = `${nextMajor}.${nextMinor}.${nextPatch}`;
const releaseTitle = `RP-Hub ${packageJson.upstreamVersion} · 二开 ${version}`;

// The PR may include English review notes, test results and versioning directives.
// Only the user-facing Markdown section belongs in the in-app announcement.
const notes = body.replace(/<!--[\s\S]*?-->/g, '').replace(/\r\n?/g, '\n');
const heading = /^##[ \t]+更新公告[ \t]*$/m.exec(notes);
const section = heading
    ? notes.slice(heading.index + heading[0].length).split(/^#{1,2}[ \t]+/m, 1)[0].trim()
    : '';
const summary = title.replace(/^[a-z]+(?:\([^)]*\))?!?:\s*/i, '');
const entries = section.split('\n')
    .map(line => line.trim())
    .filter(line => !/^#{1,6}\s/.test(line) && /\p{Script=Han}/u.test(line))
    .map(line => line.replace(/^(?:[-*+]|\d+[.)])\s+/, '').replace(/\*\*(.+?)\*\*/g, '$1'));
if (!entries.length) {
    entries.push(/\p{Script=Han}/u.test(summary) ? summary : '详细改动请查看 GitHub 上的版本说明');
}
const announcement = entries.map(text => `- ${text}`).join('\n');
const releaseDate = new Date().toLocaleDateString('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
});
const escapedAnnouncement = announcement.replaceAll('\\', '\\\\').replaceAll('`', '\\`').replaceAll('${', '\\${');
const sourcePath = 'assets/js/fork-update.js';
let source = await readFile(sourcePath, 'utf8');
const updatePattern = /window\.RPHubLatestUpdate = Object\.freeze\(\{\s*id:\s*(\d+)\s*,\s*(?:forkVersion:\s*'[^']*'\s*,\s*)?title:\s*'[^']*'\s*,\s*content:\s*`[\s\S]*?`\s*\}\);/;

const currentUpdate = (base ? fromBase(sourcePath) : source).match(updatePattern);
if (!currentUpdate) {
    throw new Error(`Could not locate the update announcement in ${sourcePath}.`);
}

const latestUpdateId = Number(currentUpdate[1]) + 1;
if (latestUpdateId > 99999) {
    throw new Error('The five-digit update announcement ID has reached its limit.');
}

const replacement = [
    'window.RPHubLatestUpdate = Object.freeze({',
    `    id: ${latestUpdateId},`,
    `    forkVersion: '${version}',`,
    `    title: '${releaseTitle}',`,
    '    content: `',
    `### ${releaseTitle}`,
    '',
    escapedAnnouncement,
    '',
    `#### 更新时间：${releaseDate}`,
    '    `',
    '});'
].join('\n');

if (!updatePattern.test(source)) throw new Error('Missing fork announcement in PR');
const updated = source.replace(updatePattern, () => replacement);
if (process.argv.includes('--check')) {
    const withoutDate = text => text.replaceAll('\r\n', '\n')
        .replace(/#### 更新时间：\d{4}\/\d{2}\/\d{2}/, '#### 更新时间');
    if (packageJson.version !== version || withoutDate(source) !== withoutDate(updated)) {
        throw new Error('Stale PR version or announcement. Update from develop and convert back to draft to regenerate.');
    }
    process.exit(0);
}
source = updated;
await writeFile(sourcePath, source);

packageJson.version = version;
await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
console.log(`Prepared ${releaseTitle} with update announcement ${String(latestUpdateId).padStart(5, '0')}.`);

function compareVersions(left, right) {
    const a = left.split('.').map(Number);
    const b = right.split('.').map(Number);
    for (let index = 0; index < 3; index++) {
        if (a[index] !== b[index]) return a[index] - b[index];
    }
    return 0;
}
