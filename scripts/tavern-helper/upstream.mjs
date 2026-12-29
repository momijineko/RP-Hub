import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('.', import.meta.url));
export const projects = {
    helper: {
        repo: 'N0VI028/JS-Slash-Runner', revision: 'e9deb3fb1731556a4cf4a8807396e69c9b30437a',
        files: ['manifest.json', 'src/function/chat_message.ts', 'src/function/variables.ts',
            'src/function/worldbook.ts', 'src/function/lorebook_entry.ts', 'src/function/preset.ts',
            'src/function/inject.ts', 'src/function/slash.ts', 'src/function/character.ts', 'src/function/persona.ts',
            'src/function/tavern_regex.ts',
            'src/function/event.ts', 'src/function/util.ts', 'src/util/algorithm.ts', 'src/util/message.ts']
    },
    mvu: {
        repo: 'MagicalAstrogy/MagVarUpdate', revision: 'd8c59bf2d5981d4a0f0d5185b5b5f4cf10bcc4d6',
        files: ['src/function/update_variables.ts', 'src/function/update/structured_update.ts',
            'src/function/schema.ts', 'src/function/initvar/variable_init.ts',
            'src/function/global/index.ts', 'src/variable_def.ts', 'src/util.ts', 'src/normalize_base_url.ts']
    },
    resource: {
        repo: 'StageDog/tavern_resource', revision: 'c00555ae8d11fd6dc6ed248f2e5ee53dc7028cf6',
        files: ['util/common.ts', 'util/mvu_zod.ts']
    }
};

async function source(project, path) {
    const { repo, revision } = projects[project];
    const file = join(root, '.upstream', project, revision, path);
    try {
        return await readFile(file, 'utf8');
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
    const response = await fetch(`https://raw.githubusercontent.com/${repo}/${revision}/${path}`, {
        signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error(`${repo}/${path}: HTTP ${response.status}`);
    const text = await response.text();
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
    return text;
}

export const sources = Object.fromEntries(await Promise.all(
    Object.entries(projects).flatMap(([id, project]) => ['LICENSE', ...project.files].map(
        async path => [`${id}/${path}`, await source(id, path)]
    ))
));
