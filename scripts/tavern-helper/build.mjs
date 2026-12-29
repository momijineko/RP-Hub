import { build } from 'esbuild';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, posix, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { projects, root, sources } from './upstream.mjs';

const out = resolve(root, '../../assets/tavern-helper');
const adapters = new Set([
    'helper/src/function/displayed_message', 'helper/src/panel/optimize/better_message_to_load',
    'helper/src/tauritavern_chat_surface', 'helper/src/util/tavern', 'helper/src/function/util',
    'helper/src/function/script', 'helper/src/store/iframe_runtimes', 'helper/src/store/settings',
    'helper/src/function/lorebook', 'helper/src/function/raw_character', 'helper/src/function/macro_like',
    'helper/src/util/compatibility', 'helper/src/util/worldbook_binding',
    'helper/src/store/variable_schemas', 'mvu/src/function/update/invoke_extra_model',
    'mvu/src/store', 'mvu/src/i18n'
]);

// Resolve each project's own @/ alias. Unknown imports fail the build.
export const upstream = {
    name: 'pinned-tavern-modules',
    setup(builder) {
        // Only the read paths of character/persona are used. Never bundle upload helpers.
        builder.onResolve({ filter: /^(is-blob|object-to-formdata)$/ }, args =>
            args.namespace === 'upstream' ? { path: join(root, 'adapter.js') } : undefined);
        builder.onResolve({ filter: /^(?:helper\/|mvu\/|resource\/|@sillytavern\/|@\/|@util\/|\.)/ }, args => {
            let path = args.path;
            if (path.startsWith('.') && args.namespace !== 'upstream') return;
            if (path.startsWith('.')) path = posix.join(posix.dirname(args.importer), path);
            if (path.startsWith('@/')) path = `${args.importer.split('/')[0]}/src/${path.slice(2)}`;
            if (path.startsWith('@util/')) path = `resource/${path.slice(1)}`;
            // Direct runtime imports can use the original utilities. Their internal
            // iframe lookup still needs a stable local identity for event listeners.
            if ((args.namespace === 'upstream' && adapters.has(path)) || path.startsWith('@sillytavern/')) {
                return { path: join(root, 'adapter.js') };
            }
            return { path: `${path}.ts`, namespace: 'upstream' };
        });
        builder.onLoad({ filter: /.*/, namespace: 'upstream' }, ({ path }) => {
            let contents = sources[path];
            if (!contents) throw Error(`Unpinned import: ${path}`);
            if (path === 'mvu/src/function/global/index.ts') contents += '\nexport { createMvu };';
            if (path === 'helper/src/function/preset.ts') contents += '\nexport { fromPreset };';
            // Parse relaxed data, never execute model output as JavaScript.
            if (path === 'resource/util/mvu_zod.ts') {
                const expression = 'new Function(`return ${trimmed};`)()';
                if (!contents.includes(expression)) throw Error('Review upstream Zod parser');
                contents = `import JSON5 from 'json5';\n${contents.replace(expression, 'JSON5.parse(trimmed)')}`;
            }
            return { contents, loader: 'ts', resolveDir: root };
        });
    }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildLight();

async function buildLight() {
    const result = await build({
        absWorkingDir: root, entryPoints: ['runtime.js'], write: false, bundle: true,
        minify: true, legalComments: 'inline', metafile: true, platform: 'browser', target: 'es2022',
        define: { 'process.env.NODE_ENV': '"production"', __VUE_OPTIONS_API__: 'true',
            __VUE_PROD_DEVTOOLS__: 'false', __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false' },
        plugins: [upstream]
    });
    const code = result.outputFiles[0].text;
    const version = JSON.parse(sources['helper/manifest.json']).version;
    const digest = createHash('sha256').update(code).digest('hex');
    const notices = [
        'RP-Hub by STA1N156 (https://github.com/STA1N156/RP-Hub). Modified by momijineko/RP-Hub contributors.',
        'CC BY-NC 4.0 https://creativecommons.org/licenses/by-nc/4.0/ (see LICENSE).',
        'Changes: independent sessions, alternate greetings, sandbox and optional Tavern Helper compatibility.',
        'Third-party components retain their own licenses. Selected modules use local bindings, additional exports',
        'and a JSON5 data parser in place of dynamic code evaluation.',
        ...Object.entries(projects).map(([id, { repo, revision }]) =>
            `${repo} https://github.com/${repo}/tree/${revision}\n${sources[id + '/LICENSE']}`)
    ];
    const packages = new Set();
    for (const key of Object.keys(result.metafile.outputs[Object.keys(result.metafile.outputs)[0]].inputs)) {
        const name = key.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1];
        if (name) packages.add(name);
    }
    for (const name of [...packages].sort()) {
        const dir = join(root, 'node_modules', name);
        const meta = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
        const files = (await readdir(dir)).filter(f => /^(?:licen[sc]e|notice|copying)\b/i.test(f));
        const texts = await Promise.all(files.map(f => readFile(join(dir, f), 'utf8')));
        if (name === 'seedrandom') {
            texts.push((await readFile(join(dir, 'seedrandom.js'), 'utf8')).split('*/')[0].slice(2));
            texts.push((await readFile(join(dir, 'lib/alea.js'), 'utf8')).split('(function')[0].replace(/^\/\/ ?/gm, ''));
        } else if (name === 'javascript-natural-sort') {
            texts.push((await readFile(join(dir, 'naturalSort.js'), 'utf8')).split('*/')[0].slice(2));
        }
        if (!texts.length) throw Error(`Review notices for ${name}`);
        notices.push(`${name} ${meta.version} (${meta.license})\n${texts.join('\n').trim()}`);
    }
    await mkdir(out, { recursive: true });
    await writeFile(join(out, 'NOTICES.txt'), notices.join('\n\n').replace(/[ \t]+$/gm, '').trimEnd() + '\n');
    await writeFile(join(out, 'manifest.js'), `window.RPHubHelperPackage = ${JSON.stringify({ version, digest })};\n`);
    // Inert string for file://, web and Capacitor. Only the opaque iframe evaluates this code.
    await writeFile(join(out, 'runtime.js'), `/* See NOTICES.txt */\ndocument.currentScript.packageSource=${JSON.stringify(code)};\n`);
    console.log(`Tavern Helper ${version}, ${code.length} bytes, ${digest}`);
}
