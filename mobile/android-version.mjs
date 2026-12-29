import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// Capacitor generates app/build.gradle from scratch. Apply the checked-out fork's version after sync.
const root = resolve(process.argv[2] || '.');
const { version } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const match = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.exec(version);
if (!match) throw new Error(`Cannot encode fork version ${version} as an Android versionCode`);
const [major, minor, patch] = match.slice(1).map(Number);
const name = process.argv[3] || version;
if (name !== version && name !== `${version}-dev`) throw new Error('Release tag does not match package version');
const base = major * 1_000_000 + minor * 1_000 + patch;
// Preserve existing signed releases through 0.4.0; stable upgrades its matching dev build.
const code = base <= 4000 ? base + 1 : base * 2 + (name === version ? 2 : 1);
if (code > 2_100_000_000) throw new Error('Android versionCode exceeds the supported range');
const path = resolve(root, 'mobile/android/app/build.gradle');
const source = await readFile(path, 'utf8');
const codeLine = /^(\s*versionCode\s+)\d+$/m;
const nameLine = /^(\s*versionName\s+)"[^"\r\n]*"$/m;
if (!codeLine.test(source) || !nameLine.test(source)) throw new Error('Unexpected Android project template');
await writeFile(path, source.replace(codeLine, (_, prefix) => prefix + code)
    .replace(nameLine, (_, prefix) => `${prefix}"${name}"`));
console.log(`Android version ${name} (${code})`);
