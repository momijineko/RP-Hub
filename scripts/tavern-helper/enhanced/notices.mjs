import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import { dir, helperSources } from './sources.mjs';
import { fileURLToPath } from 'node:url';

// The helper is already bundled. Its imports are invisible to our esbuild metafile,
// so include the entire production dependency graph pinned by its lockfile.
const cache = join(dir, '../.upstream/licenses');
function dependencies(lock) {
    const { packages, snapshots, importers } = parse(lock);
    const seen = new Set(), graph = new Map();
    function visit(deps) {
        for (const [name, spec] of Object.entries(deps || {})) {
            if (name.startsWith('@types/')) continue;
            const full = `${name}@${spec.version || spec}`;
            if (seen.has(full)) continue;
            seen.add(full);
            const id = full.split('(')[0];
            const integrity = packages[id]?.resolution.integrity;
            if (!integrity || !snapshots[full]) throw Error(`Review helper dependency ${full}`);
            graph.set(id, { id, name, version: id.slice(name.length + 1), integrity });
            visit(snapshots[full].dependencies);
        }
    }
    visit(importers['.'].dependencies);
    return [...graph.keys()].sort().map(id => graph.get(id));
}

async function license({ id, name, version, integrity }) {
    const [algorithm, expected] = integrity.split('-');
    const filename = `${name.split('/').at(-1)}-${version}.tgz`;
    const path = join(cache, id.replace('/', '_') + '.tgz');
    let input;
    try { input = await readFile(path); }
    catch (error) {
        if (error.code !== 'ENOENT') throw error;
        const url = `https://registry.npmjs.org/${name}/-/${filename}`;
        const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
        if (!response.ok) throw Error(`${id}: HTTP ${response.status}`);
        input = Buffer.from(await response.arrayBuffer());
        check();
        await writeFile(path, input);
    }
    function check() {
        if (createHash(algorithm).update(input).digest('base64') !== expected) throw Error(`Integrity mismatch: ${id}`);
    }
    check();
    // Read only named text files to stdout; never unpack or run the downloaded packages.
    const tar = (...args) => execFileSync('tar', args, { input, encoding: 'utf8', windowsHide: true });
    const names = tar('-tzf', '-').split(/\r?\n/);
    const manifest = names.find(n => /^[\w.-]+\/package\.json$/.test(n));
    if (!manifest) throw Error(`Missing metadata for ${id}`);
    const meta = JSON.parse(tar('-xzOf', '-', manifest));
    const files = names.filter(n => /^[\w.-]+\/(?:licen[sc]e|notice|copying)(?:[._-][\w.-]+)?$/i.test(n));
    let text = files.map(n => tar('-xzOf', '-', n).trim()).join('\n');
    if (['isarray', 'agent-base', 'https-proxy-agent'].includes(name)) {
        text = tar('-xzOf', '-', 'package/README.md').match(/Copyright \(c\)[\s\S]+?SOFTWARE\./)?.[0]
            ?.replaceAll('&lt;', '<').replaceAll('&gt;', '>');
    }
    if (name === 'pako') {
        const header = tar('-xzOf', '-', 'package/lib/zlib/inflate.js').match(/\/\/ \(C\)[\s\S]+?source distribution\./);
        if (!header) throw Error('Review pako zlib notice');
        text += `\n${header[0]}`;
    }
    if (id === 'vue-word-highlighter@1.2.6') {
        // The npm archive only links to the MIT license. Use its gitHead.
        const path = join(cache, id + '.LICENSE');
        const digest = '3453f8a22c81dba2f5449a04edad5ebddee1bb8be28c5fc237db4e7ae5c88597';
        try { text = await readFile(path, 'utf8'); }
        catch (error) {
            if (error.code !== 'ENOENT') throw error;
            const url = 'https://raw.githubusercontent.com/kawamataryo/vue-word-highlighter/42fce7daac90e44fd862c38c858bd7ca78c4f60f/LICENSE';
            text = await (await fetch(url, { signal: AbortSignal.timeout(30000) })).text();
        }
        if (createHash('sha256').update(text).digest('hex') !== digest) throw Error(`Review ${id} license`);
        await writeFile(path, text);
    }
    return { id, type: meta.license, text: text?.replace(/\r\n/g, '\n') || '' };
}

export async function helperNotices(lock) {
    await mkdir(cache, { recursive: true });
    const queue = dependencies(lock);
    const results = [];
    await Promise.all(Array.from({ length: 6 }, async () => {
        while (queue.length) results.push(await license(queue.shift()));
    }));
    const groups = new Map();
    const missing = [];
    for (const { id, type, text } of results.sort((a, b) => a.id < b.id ? -1 : 1)) {
        if (!text || !/^(MIT|Apache-2.0|BSD-[23]-Clause|ISC|0BSD|CC0-1.0|Unlicense|\(MIT AND Zlib\)|\(MIT OR CC0-1.0\)|\(MIT OR GPL-3.0-or-later\)|\(MIT OR GPL-3.0\))$/.test(type)) {
            missing.push(`${id} (${type}, ${text.length} chars)`);
        }
        if (!groups.has(text)) groups.set(text, []);
        groups.get(text).push(`${id} (${type})`);
    }
    if (missing.length) throw Error('Review notices:\n' + missing.join('\n'));
    return [...groups].map(([text, names]) => `${names.join(', ')}\n${text}`).join('\n\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    console.log('Helper notices:', (await helperNotices((await helperSources()).lock)).length);
}
