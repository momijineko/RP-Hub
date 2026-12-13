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
const forkSuffix = '+momijineko';
const numericVersion = /^\d+\.\d+\.\d+$/;
const currentPackageVersion = stripForkSuffix(packageJson.version);
if (!numericVersion.test(currentPackageVersion)) {
    throw new Error(`Invalid package.json version: ${packageJson.version}`);
}

// Upstream tags have an independent history, even when they have higher version numbers.
const tags = execFileSync('git', ['tag', '--list', `*${forkSuffix}`], { encoding: 'utf8' })
    .split(/\r?\n/)
    .map(stripForkSuffix)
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
// Build metadata identifies fork releases without changing SemVer precedence or marking them prereleases.
const version = `${nextMajor}.${nextMinor}.${nextPatch}${forkSuffix}`;

const announcement = body || `Changes from pull request #${pullRequestNumber}.`;
const escapedAnnouncement = announcement.replaceAll('\\', '\\\\').replaceAll('`', '\\`').replaceAll('${', '\\${');
const sourcePath = 'assets/js/built-in-content.js';
let source = await readFile(sourcePath, 'utf8');
const updatePattern = /window\.RPHubLatestUpdate = Object\.freeze\(\{\s*id:\s*(\d+)\s*,\s*title:\s*'[^']*'\s*,\s*content:\s*`[\s\S]*?`\s*\}\);/;

const currentUpdate = source.match(updatePattern);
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
    `    title: 'RP-Hub ${version}',`,
    '    content: `',
    `### RP-Hub ${version}`,
    '',
    escapedAnnouncement,
    '',
    `#### 更新时间：${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' })}`,
    '    `',
    '});'
].join('\n');

source = source.replace(updatePattern, () => replacement);
await writeFile(sourcePath, source);

packageJson.version = version;
await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
console.log(`Prepared RP-Hub ${version} with update announcement ${String(latestUpdateId).padStart(5, '0')}.`);

function stripForkSuffix(version) {
    if (typeof version !== 'string') return '';
    return version.endsWith(forkSuffix) ? version.slice(0, -forkSuffix.length) : version;
}

function compareVersions(left, right) {
    const a = left.split('.').map(Number);
    const b = right.split('.').map(Number);
    for (let index = 0; index < 3; index++) {
        if (a[index] !== b[index]) return a[index] - b[index];
    }
    return 0;
}
