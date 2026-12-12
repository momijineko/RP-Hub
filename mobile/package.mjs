import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const mobileDirectory = dirname(fileURLToPath(import.meta.url));
const platform = process.argv[2];
const buildType = process.argv[3];

if (!['android', 'ios'].includes(platform)) {
    throw new Error('Usage: node package.mjs <android|ios> [apk]');
}
if (platform === 'ios' && process.platform !== 'darwin') {
    throw new Error('iOS packaging requires macOS with Xcode installed.');
}

function run(command, args, options = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            cwd: options.cwd ?? mobileDirectory,
            stdio: 'inherit',
            shell: options.shell ?? false
        });
        child.once('error', reject);
        child.once('exit', code => {
            if (code === 0) resolve();
            else reject(new Error(`${command} exited with code ${code}.`));
        });
    });
}

await run(process.execPath, [join(mobileDirectory, 'build.mjs')]);
const capacitor = join(mobileDirectory, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor');
try {
    await access(join(mobileDirectory, platform));
} catch {
    await run(process.execPath, [capacitor, 'add', platform]);
}
await run(process.execPath, [capacitor, 'sync', platform]);

if (buildType === 'apk') {
    if (platform !== 'android') throw new Error('APK output is available for Android only.');
    const gradle = process.platform === 'win32' ? 'gradlew.bat' : './gradlew';
    await run(gradle, ['assembleDebug'], {
        cwd: join(mobileDirectory, 'android'),
        shell: process.platform === 'win32'
    });
    console.log('APK created at android/app/build/outputs/apk/debug/app-debug.apk');
}
