import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const web = resolve(process.env.RPHUB_WEB_ROOT || join(root, 'mobile/www'));
const metadata = JSON.parse(await readFile(join(dist, 'catalog.json')));
const folder = join(dist, 'delivery');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const files = {};
async function collect(base, path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
        const file = join(path, entry.name);
        if (entry.isDirectory()) await collect(base, file);
        if (!entry.isFile()) continue;
        const name = relative(base, file).split(sep).join('/');
        files[name] = await readFile(file);
    }
}
for (const name of ['assets', 'character', 'novel']) await collect(web, join(web, name));
for (const name of ['index.html', 'LICENSE']) files[name] = await readFile(join(web, name));
for (const name of ['README.md', 'README.en.md']) files[name] = await readFile(join(root, name));
for (const file of ['assets/js/app.js', 'assets/js/runtime-services.js', 'assets/js/core-utils.js',
    'assets/css/greetings.css', 'assets/js/greetings.js', 'assets/tavern-helper/enhanced.js', 'assets/tavern-helper/runtime.js',
    'assets/tavern-helper/enhanced-payload.js', 'assets/tavern-helper/NOTICES.txt', 'assets/tavern-helper/ENHANCED-NOTICES.txt',
    'assets/js/tavern-helper.js', 'assets/js/tavern-packages.js', 'assets/js/tavern-compat.js']) {
    if (sha(files[file]) !== sha(await readFile(join(root, file)))) {
        throw Error(`Rebuild web assets: ${file}`);
    }
}
if (!files['assets/tavern-helper/enhanced.js'].includes(metadata.sha256)) throw Error('Stale catalog');
if (!files['assets/vendor/vue.global.prod.js']) throw Error('Run mobile/build.mjs first');
for (const [name, bytes] of Object.entries(files)) {
    if (!/\.(js|html)$/.test(name) || name.startsWith('assets/vendor/')) continue;
    const prefix = /^(?:character|novel)\//.test(name) ? '../' : './';
    files[name] = Buffer.from(bytes.toString().replaceAll('/assets/vendor/', prefix + 'assets/vendor/'));
}
files['Tavern-Runtime.md'] = await readFile(join(root, 'scripts/tavern-helper/README.md'));
const runtime = {};
for (const name of [metadata.file, 'catalog.json', 'NOTICES.txt']) {
    runtime[`tavern-runtime/${name}`] = await readFile(join(dist, name));
}
if (sha(runtime[`tavern-runtime/${metadata.file}`]) !== metadata.sha256) throw Error('Package checksum mismatch');
const outputs = {
    'RP-Hub-web.zip': zipSync(files, { level: 6 }),
    'RP-Hub-offline-kit.zip': zipSync({ ...files, ...runtime }, { level: 6 }),
    ...runtime
};
const hashes = [];
for (const [name, bytes] of Object.entries(outputs)) {
    const dest = join(folder, name);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, bytes);
    hashes.push(`${sha(bytes)}  ${name}`);
    console.log(`${name} ${bytes.length} bytes`);
}
await writeFile(join(folder, 'SHA256SUMS.txt'), hashes.join('\n') + '\n');
// Keep earlier builds in dist, but offer only the matching package in the offline kit.
const runtimeDir = join(folder, 'tavern-runtime');
for (const entry of await readdir(runtimeDir, { withFileTypes: true })) {
    if (entry.isFile() && /^rp-tavern-[a-f0-9]{12}\.rptavern$/.test(entry.name) && entry.name !== metadata.file) {
        const source = await readFile(join(dist, entry.name)).catch(() => null);
        if (source?.equals(await readFile(join(runtimeDir, entry.name)))) await unlink(join(runtimeDir, entry.name));
    }
}
for (const [name, bytes] of Object.entries(files)) {
    const dest = join(folder, 'web', name);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, bytes);
}
