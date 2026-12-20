import { build } from 'esbuild';
import { parse } from 'acorn';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { upstream } from '../build.mjs';
import { sources } from '../upstream.mjs';
import { dir, directory, dist, helper, prepareSources, st } from './sources.mjs';

await prepareSources();
const text = path => readFile(path, 'utf8');
const publicDir = join(directory(st), 'public');
const artifact = join(directory(helper), 'dist/index.js');
const version = JSON.parse(sources['helper/manifest.json']).version;
if (JSON.parse(await text(join(directory(st), 'package.json'))).version !== st.version) throw Error('Unexpected ST');

// Select declarations using the upstream AST. Importing all of utils.js starts the full web UI.
const utils = await text(join(publicDir, 'scripts/utils.js'));
const selected = new Set(['Stopwatch', 'escapeHtml', 'convertValueType', 'onlyUniqueJson', 'getStringHash',
    'delay', 'isTrueBoolean', 'isFalseBoolean', 'isDataURL', 'escapeRegex', 'regexFromString', 'uuidv4',
    'sortIgnoreCaseAndAccents', 'stringToRange']);
const declarations = parse(utils, { ecmaVersion: 'latest', sourceType: 'module' }).body
    .filter(node => node.type === 'ExportNamedDeclaration' && selected.has(node.declaration?.id?.name))
    .map(node => utils.slice(node.start, node.end));
if (declarations.length !== selected.size) throw Error('Review ST utilities');
const commands = await text(join(publicDir, 'scripts/slash-commands.js'));
const callbacks = new Set(['getMessagesCallback', 'setInputCallback', 'runCallback', 'abortCallback', 'delayCallback']);
const actions = parse(commands, { ecmaVersion: 'latest', sourceType: 'module' }).body
    .filter(node => node.type === 'FunctionDeclaration' && callbacks.has(node.id.name))
    .map(node => `export ${commands.slice(node.start, node.end)}`);
if (actions.length !== callbacks.size) throw Error('Review ST command callbacks');

const original = {
    name: 'original-tavern',
    setup(builder) {
        builder.onResolve({ filter: /^tavern-dist$/ }, () => ({ path: artifact }));
        builder.onLoad({ filter: /dist[\\/]index\.js$/ }, async ({ path }) => {
            if (path !== artifact) return;
            const original = await text(path);
            // Vue already exists locally. Remove the pinned panel's devtools CDN registration.
            const tag = 'nf(`https://testingcf.jsdelivr.net/npm/vue/dist/vue.runtime.global.prod.min.js`);';
            if (original.split(tag).length !== 2) throw Error('Review upstream Vue loader');
            return { contents: original.replace(tag, ''), loader: 'js' };
        });
        builder.onResolve({ filter: /^(?:st:|\.{1,2}\/)/ }, args => {
            let path;
            if (args.path.startsWith('st:')) path = args.path.slice(3);
            else if (args.importer === artifact && args.path.startsWith('../../../../../')) path = args.path.slice(15);
            else if (args.namespace === 'st') path = posix.join(posix.dirname(args.importer), args.path);
            else return;
            if (path === 'scripts/macros/engine/MacroLexer.js') return { namespace: 'utils', path: 'lexer.js' };
            if (/^scripts\/(?:slash-commands\/\w+|variables|extensions\/regex\/engine|macros\/engine\/MacroFlags|autocomplete\/(?:AutoComplete\w+|EnhancedMacroAutoCompleteOption))\.js$/.test(path)) {
                return { namespace: 'st', path };
            }
            return { path: join(dir, 'host.js') };
        });
        builder.onLoad({ filter: /.*/, namespace: 'st' }, async ({ path }) => ({
            contents: await text(join(publicDir, path)), loader: 'js'
        }));
        builder.onResolve({ filter: /^st-utils$/ }, () => ({ namespace: 'utils', path: 'selected.js' }));
        builder.onResolve({ filter: /^st-actions$/ }, () => ({ namespace: 'utils', path: 'actions.js' }));
        builder.onLoad({ filter: /^actions\.js$/, namespace: 'utils' }, () => ({
            contents: `import { chat, system_message_types, t } from 'st:script.js';
                import { stringToRange, delay, isTrueBoolean, isFalseBoolean } from 'st-utils';
                import { SlashCommandClosure } from 'st:scripts/slash-commands/SlashCommandClosure.js';
                import { SlashCommandBreakController } from 'st:scripts/slash-commands/SlashCommandBreakController.js';
                import { SlashCommandNamedArgumentAssignment } from 'st:scripts/slash-commands/SlashCommandNamedArgumentAssignment.js';
                ${actions.join('\n')}`
        }));
        builder.onLoad({ filter: /^lexer\.js$/, namespace: 'utils' }, async () => {
            const source = await text(join(publicDir, 'scripts/macros/engine/MacroLexer.js'));
            const token = parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body
                .find(node => node.declaration?.declarations?.[0]?.id.name === 'MACRO_VARIABLE_SHORTHAND_PATTERN');
            return { contents: source.slice(token.start, token.end) };
        });
        builder.onLoad({ filter: /^selected\.js$/, namespace: 'utils' }, () => ({
            contents: `import { SlashCommandClosure } from 'st:scripts/slash-commands/SlashCommandClosure.js';\n${declarations.join('\n')}`
        }));
    }
};
const result = await build({
    absWorkingDir: dir, entryPoints: ['engine.js'], write: false, bundle: true, format: 'esm',
    minify: !process.env.DEBUG_RUNTIME, legalComments: 'inline', metafile: true, platform: 'browser', target: 'es2022',
    define: { 'process.env.NODE_ENV': '"production"', __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false',
        __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false', 'import.meta.url': '"https://localhost/scripts/extensions/third-party/JS-Slash-Runner/dist/index.js"',
        __ST_VERSION__: JSON.stringify(st.version), __HELPER_VERSION__: JSON.stringify(version),
        __TEMPLATE_WORKER__: JSON.stringify(`${await text(join(dir, '../node_modules/ejs/ejs.min.js'))}\n${await text(join(dir, 'templates-worker.js'))}`) },
    plugins: [original, upstream]
});
const code = result.outputFiles[0].text;
const notices = [
    await text(join(dir, '../../../assets/tavern-helper/NOTICES.txt')),
    `${st.repo} https://github.com/${st.repo}/tree/${st.revision}\n${await text(join(directory(st), 'LICENSE'))}`,
    `Popper\n${await text(join(dir, '../node_modules/@popperjs/core/LICENSE.md'))}`,
    `EJS\n${await text(join(dir, '../node_modules/ejs/LICENSE'))}`
].join('\n');
const raw = Buffer.from(JSON.stringify({ format: 1, helper: version, tavern: st.version, code, notices }));
const bytes = gzipSync(raw, { level: 9 });
const sha256 = createHash('sha256').update(bytes).digest('hex');
const file = `rp-tavern-${sha256.slice(0, 12)}.rptavern`;
const metadata = { format: 1, version: '1.0.2', helper: version, tavern: st.version, file, sha256,
    size: bytes.length, unpacked: raw.length };
await mkdir(dist, { recursive: true });
await writeFile(join(dist, file), bytes);
await writeFile(join(dist, 'catalog.json'), JSON.stringify(metadata, null, 2));
await writeFile(join(dist, 'NOTICES.txt'), notices);
await writeFile(join(dir, '../../../assets/tavern-helper/enhanced.js'),
    `window.RPHubEnhancedPackage = ${JSON.stringify(metadata)};\n`);
console.log(metadata);
if (process.argv.includes('--smoke')) await import('./smoke.mjs');
