import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { projects } from '../upstream.mjs';

export const st = {
    repo: 'SillyTavern/SillyTavern', revision: '82b64a45c34facbc98ff4b9f33c067d3ccab6a17', version: '1.19.1'
};
export const dir = fileURLToPath(new URL('.', import.meta.url));
export const dist = join(dir, '../dist');
export const helper = projects.helper;

async function fetchFile(url, path) {
    try { return await readFile(path); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
    if (!response.ok) throw Error(`HTTP ${response.status}: ${url}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    await writeFile(path, bytes);
    return bytes;
}

export function directory(project) {
    return join(dir, '../.upstream', project.repo.split('/')[1], project.revision);
}

async function prepare(project, select) {
    const base = directory(project);
    await mkdir(base, { recursive: true });
    const zip = await fetchFile(`https://codeload.github.com/${project.repo}/zip/${project.revision}`, join(base, 'source.zip'));
    const prefix = `${project.repo.split('/')[1]}-${project.revision}/`;
    const files = unzipSync(zip, { filter: ({ name }) => name.startsWith(prefix) && select.test(name.slice(prefix.length)) });
    if (!Object.keys(files).length) throw Error(`Missing sources for ${project.repo}`);
    for (const [name, bytes] of Object.entries(files)) {
        const path = name.slice(prefix.length);
        if (path.includes('..') || path.includes('\\') || path.includes(':')) throw Error('Invalid archive path');
        await mkdir(join(base, path, '..'), { recursive: true });
        await writeFile(join(base, path), bytes);
    }
    console.log(`${project.repo}: ${Object.keys(files).length} pinned sources`);
}

export async function prepareSources() {
    await Promise.all([
        prepare(st, /^(?:LICENSE|package\.json|public\/(?:script\.js|scripts\/.*\.js|index\.html))$/),
        prepare(helper, /^(?:LICENSE|manifest\.json|dist\/(?:index\.js|style\.css)|lib\/jsoneditor\.js|src\/.*\.(?:ts|vue))$/)
    ]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await prepareSources();
