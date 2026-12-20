import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { projects } from '../upstream.mjs';

export const dir = fileURLToPath(new URL('.', import.meta.url));
export const dist = join(dir, '../dist');
// Only an API target for cards that compare getTavernVersion().
export const apiVersion = '1.19.1';
const { repo, revision } = projects.helper;
const cache = join(dir, '../.upstream/JS-Slash-Runner', revision);

export async function helperSources() {
    const path = join(cache, 'source.zip');
    let archive;
    try { archive = await readFile(path); }
    catch (error) {
        if (error.code !== 'ENOENT') throw error;
        const response = await fetch(`https://codeload.github.com/${repo}/zip/${revision}`, {
            signal: AbortSignal.timeout(120000)
        });
        if (!response.ok) throw Error(`Helper archive: HTTP ${response.status}`);
        archive = Buffer.from(await response.arrayBuffer());
        await mkdir(cache, { recursive: true });
        await writeFile(path, archive);
    }
    const prefix = `JS-Slash-Runner-${revision}/`;
    const entry = prefix + 'dist/index.js', lock = prefix + 'pnpm-lock.yaml';
    const files = unzipSync(archive, { filter: ({ name }) => name === entry || name === lock });
    return { entry: Buffer.from(files[entry]).toString(), lock: Buffer.from(files[lock]).toString() };
}
