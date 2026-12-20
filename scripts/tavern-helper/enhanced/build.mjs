import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { upstream } from '../build.mjs';
import { projects, sources } from '../upstream.mjs';
import { apiVersion, dir, dist, helperSources } from './sources.mjs';
import { helperNotices } from './notices.mjs';

const { entry, lock } = await helperSources();
const out = join(dir, '../../../assets/tavern-helper');
const text = path => readFile(path, 'utf8');
const helper = JSON.parse(sources['helper/manifest.json']).version;
const revision = projects.helper.revision;
const digest = text => createHash('sha256').update(text).digest('hex');
const result = await build({
    absWorkingDir: dir, entryPoints: ['engine.js'], write: false, bundle: true, format: 'esm',
    minify: true, legalComments: 'inline', metafile: true, platform: 'browser', target: 'es2022',
    define: { 'process.env.NODE_ENV': '"production"', __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false',
        __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false', __COMPAT_VERSION__: JSON.stringify(apiVersion),
        __TEMPLATE_WORKER__: JSON.stringify(`${await text(join(dir, '../node_modules/ejs/ejs.min.js'))}\n${await text(join(dir, 'templates-worker.js'))}`) },
    plugins: [upstream]
});
const code = result.outputFiles[0].text;
const inputs = Object.keys(result.metafile.inputs);
for (const key of inputs) {
    if (/(?:\.upstream\/|^st:|sillytavern\/)/i.test(key)) throw Error(`Unexpected external host source: ${key}`);
}
const notices = [
    'RP-Hub enhanced compatibility runtime. Host APIs and command interpreter by RP-Hub contributors.',
    'The host emulates selected SillyTavern interfaces. No SillyTavern runtime is included.',
    'JS-Slash-Runner: local Vue instead of CDN, local host bindings and JSON editor, offline version checks.',
    await text(join(out, 'NOTICES.txt')),
    `Popper\n${await text(join(dir, '../node_modules/@popperjs/core/LICENSE.md'))}`,
    `EJS\n${await text(join(dir, '../node_modules/ejs/LICENSE'))}`,
    `es-module-lexer 1.7.0\n${await text(join(dir, '../node_modules/es-module-lexer/LICENSE'))}`,
    'JS-Slash-Runner production dependencies (including transitive packages; MIT option for dual licenses):',
    await helperNotices(lock)
].join('\n\n').replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trimEnd() + '\n';
const format = 2;
const raw = Buffer.from(JSON.stringify({ format, helper, tavern: apiVersion, code, entry, revision, notices }));
const bytes = gzipSync(raw, { level: 9 });
const sha256 = createHash('sha256').update(bytes).digest('hex');
const file = `rp-tavern-${sha256.slice(0, 12)}.rptavern`;
const metadata = { format, version: '2.1.0', helper, tavern: apiVersion, file, sha256, revision,
    entryHash: digest(entry), licenseHash: digest(sources['helper/LICENSE'].replace(/\r\n/g, '\n')),
    size: bytes.length, unpacked: raw.length };
await mkdir(dist, { recursive: true });
await writeFile(join(dist, file), bytes);
await writeFile(join(dist, 'catalog.json'), JSON.stringify(metadata, null, 2));
await writeFile(join(dist, 'inputs.json'), JSON.stringify(inputs, null, 2));
await writeFile(join(dist, 'NOTICES.txt'), notices);
await writeFile(join(out, 'ENHANCED-NOTICES.txt'), notices);
// file:// cannot fetch its sibling binary. The wrapper only transfers bytes;
// code is unpacked after verification and evaluated by the opaque iframe.
await writeFile(join(out, 'enhanced-payload.js'),
    `/* See ENHANCED-NOTICES.txt */\ndocument.currentScript.packageBytes="${bytes.toString('base64')}";\n`);
await writeFile(join(out, 'enhanced.js'), `window.RPHubEnhancedPackage = ${JSON.stringify(metadata)};\n`);
console.log(metadata);
if (process.argv.includes('--smoke')) await import('./smoke.mjs');
