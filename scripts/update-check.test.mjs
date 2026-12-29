import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const {
    UPDATE_CHANNEL_SELECTED_KEY,
    buildReleaseUrl,
    compareVersions,
    getDefaultChannelForVersion,
    getNativeUpdater,
    isNativeUpdaterAvailable,
    isNewer,
    isSafeReleaseUrl,
    normalizeDismissedTag,
    parseVersion,
    parseVersionTag,
    selectLatestRelease,
    useUpdateCheck
} = require('../assets/js/update-check.js');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const waitFor = async (predicate, message) => {
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline) {
        if (predicate()) return;
        await delay(10);
    }
    assert.fail(message || 'Timed out waiting for condition');
};

const installNative = plugin => {
    globalThis.window = globalThis;
    globalThis.Capacitor = {
        isNativePlatform: () => true,
        Plugins: { RPHubUpdater: plugin }
    };
    return () => {
        delete globalThis.window;
        delete globalThis.Capacitor;
        delete globalThis.RPHubLatestUpdate;
    };
};

const installWebDocument = () => {
    globalThis.window = globalThis;
    globalThis.document = {
        querySelector: selector => (selector === 'meta[name="rphub-update-check"]' ? { content: 'github' } : null),
        addEventListener: () => {},
        removeEventListener: () => {}
    };
    return () => {
        delete globalThis.window;
        delete globalThis.document;
    };
};

test('parseVersion accepts stable and development versions only', () => {
    const stable = parseVersion('0.9.1');
    assert.equal(stable.version, '0.9.1');
    assert.equal(stable.isDev, false);
    assert.deepEqual(
        [stable.major, stable.minor, stable.patch],
        [0, 9, 1]
    );

    const dev = parseVersion('0.9.1-dev');
    assert.equal(dev.version, '0.9.1-dev');
    assert.equal(dev.isDev, true);
    assert.ok(dev.rank < stable.rank);
    assert.ok(parseVersion('0.9.2-dev').rank > stable.rank);

    for (const invalid of [
        '0.9', '0.9.1.0', 'v0.9.1', '01.9.1', '0.09.1', '0.9.01',
        '0.9.1-dev2', '0.9.1-rc', '', null, undefined, 1, {}
    ]) {
        assert.equal(parseVersion(invalid), null, `expected ${String(invalid)} to be rejected`);
    }
});

test('parseVersionTag accepts only fork release tags', () => {
    const stable = parseVersionTag('momijineko-v0.9.1');
    assert.equal(stable.version, '0.9.1');
    assert.equal(stable.tag, 'momijineko-v0.9.1');
    assert.equal(stable.isDev, false);

    const dev = parseVersionTag('momijineko-v0.9.1-dev');
    assert.equal(dev.version, '0.9.1-dev');
    assert.equal(dev.isDev, true);

    for (const invalid of [
        '2.0.6', 'v0.9.1', 'momijineko-v0.9', 'momijineko-v0.9.1-rc',
        'momijineko-v01.9.1', 'momijineko-v0.9.01', 'momijineko-v0.9.1-dev-1',
        '', null, undefined, 123
    ]) {
        assert.equal(parseVersionTag(invalid), null, `expected ${String(invalid)} to be rejected`);
    }
});

test('compareVersions ranks stable above its development build', () => {
    assert.ok(compareVersions('0.9.1', '0.9.1-dev') > 0);
    assert.ok(compareVersions('0.9.1-dev', '0.9.1') < 0);
    assert.equal(compareVersions('0.9.1', '0.9.1'), 0);
    assert.ok(Number.isNaN(compareVersions('0.9.1', 'invalid')));

    assert.equal(isNewer('0.9.1', '0.9.1-dev'), true);
    assert.equal(isNewer('0.9.1-dev', '0.9.1'), false);
    assert.equal(isNewer('0.9.2-dev', '0.9.1'), true);
    assert.equal(isNewer('0.9.1', '0.9.1'), false);
    assert.equal(isNewer('invalid', '0.9.1'), false);
});

test('getDefaultChannelForVersion follows the development suffix', () => {
    assert.equal(getDefaultChannelForVersion('0.9.1-dev'), 'dev');
    assert.equal(getDefaultChannelForVersion('0.9.1'), 'stable');
    assert.equal(getDefaultChannelForVersion(''), 'stable');
    assert.equal(getDefaultChannelForVersion(null), 'stable');
    assert.equal(getDefaultChannelForVersion(undefined), 'stable');
});

test('release URLs are limited to this repository', () => {
    const safe = 'https://github.com/momijineko/RP-Hub/releases/tag/momijineko-v0.9.1';
    assert.equal(isSafeReleaseUrl(safe), true);
    assert.equal(isSafeReleaseUrl('https://github.com/momijineko/RP-Hub'), false);
    assert.equal(isSafeReleaseUrl('https://github.com/momijineko/RP-Hub.evil.example/releases'), false);
    assert.equal(isSafeReleaseUrl('https://github.com/momijineko/RP-Hub@evil.example'), false);
    assert.equal(isSafeReleaseUrl('https://github.com/someone-else/RP-Hub/releases/tag/x'), false);
    assert.equal(isSafeReleaseUrl('http://github.com/momijineko/RP-Hub/releases/tag/x'), false);
    assert.equal(isSafeReleaseUrl('https://evil.example/RP-Hub/releases/tag/x'), false);
    assert.equal(isSafeReleaseUrl(null), false);
    assert.equal(isSafeReleaseUrl(undefined), false);

    assert.equal(
        buildReleaseUrl('momijineko-v0.9.1'),
        'https://github.com/momijineko/RP-Hub/releases/tag/momijineko-v0.9.1'
    );
});

test('selectLatestRelease honors stable and dev channel rules', () => {
    const releases = [
        { tag_name: '2.0.6', html_url: 'https://evil.example/upstream' },
        { tag_name: 'momijineko-v0.8.0', html_url: buildReleaseUrl('momijineko-v0.8.0') },
        { tag_name: 'momijineko-v0.9.0', html_url: buildReleaseUrl('momijineko-v0.9.0') },
        { tag_name: 'momijineko-v0.9.1-dev', html_url: buildReleaseUrl('momijineko-v0.9.1-dev') },
        { tag_name: 'momijineko-v0.9.2', draft: true, html_url: buildReleaseUrl('momijineko-v0.9.2') },
        { tag_name: 'momijineko-v0.9.3', prerelease: true, html_url: buildReleaseUrl('momijineko-v0.9.3') }
    ];

    const stable = selectLatestRelease(releases, 'stable');
    assert.equal(stable.version, '0.9.0');
    assert.equal(stable.tag, 'momijineko-v0.9.0');
    assert.equal(stable.releaseUrl, buildReleaseUrl('momijineko-v0.9.0'));
    assert.equal(stable.isPrerelease, false);

    const dev = selectLatestRelease([
        { tag_name: 'momijineko-v0.9.0', html_url: buildReleaseUrl('momijineko-v0.9.0') },
        { tag_name: 'momijineko-v0.9.1-dev', html_url: buildReleaseUrl('momijineko-v0.9.1-dev') },
        { tag_name: 'momijineko-v0.9.2', draft: true, html_url: buildReleaseUrl('momijineko-v0.9.2') }
    ], 'dev');
    assert.equal(dev.version, '0.9.1-dev');
    assert.equal(dev.tag, 'momijineko-v0.9.1-dev');
    assert.equal(dev.isPrerelease, false);

    assert.equal(selectLatestRelease([
        { tag_name: 'momijineko-v0.9.1-dev', html_url: buildReleaseUrl('momijineko-v0.9.1-dev') },
        { tag_name: 'momijineko-v0.10.0', html_url: buildReleaseUrl('momijineko-v0.10.0') }
    ], 'dev').version, '0.10.0');

    assert.equal(selectLatestRelease(releases, 'off'), null);
    assert.equal(selectLatestRelease([], 'stable'), null);
    assert.equal(selectLatestRelease(null, 'stable'), null);
});

test('selectLatestRelease falls back when html_url is unsafe', () => {
    const release = selectLatestRelease([
        {
            tag_name: 'momijineko-v0.9.1',
            html_url: 'https://github.com/momijineko/RP-Hub.evil.example/releases/tag/momijineko-v0.9.1'
        }
    ], 'stable');
    assert.equal(release.releaseUrl, buildReleaseUrl('momijineko-v0.9.1'));

    // Even a well-formed but mismatched html_url is replaced by the canonical tag URL.
    const mismatched = selectLatestRelease([
        {
            tag_name: 'momijineko-v0.9.1',
            html_url: buildReleaseUrl('momijineko-v0.8.0')
        }
    ], 'stable');
    assert.equal(mismatched.releaseUrl, buildReleaseUrl('momijineko-v0.9.1'));

    const missing = selectLatestRelease([{ tag_name: 'momijineko-v0.9.1' }], 'stable');
    assert.equal(missing.releaseUrl, buildReleaseUrl('momijineko-v0.9.1'));
});

test('native updater loads app info, syncs settings and notifies on periodic checks', async () => {
    const calls = { appInfo: 0, settings: [], checks: [] };
    const plugin = {
        async getAppInfo() {
            calls.appInfo += 1;
            return { versionName: '0.9.0', versionCode: 900, buildFlavor: 'stable', platform: 'android' };
        },
        async setSettings(payload) {
            calls.settings.push(payload);
            return payload;
        },
        async checkForUpdate(payload) {
            calls.checks.push(payload);
            return {
                status: 'update_available',
                currentVersion: '0.9.0',
                latestVersion: '0.9.1',
                latestTag: 'momijineko-v0.9.1',
                releaseUrl: buildReleaseUrl('momijineko-v0.9.1'),
                isPrerelease: false
            };
        }
    };
    const restore = installNative(plugin);
    const notifications = [];
    const check = useUpdateCheck(note => notifications.push(note), { intervalMs: 25 });
    try {
        check();
        await waitFor(() => calls.checks.length >= 2, 'expected the periodic native check to run');
        assert.equal(calls.appInfo, 1);
        assert.deepEqual(calls.settings[0], { channel: 'stable', notifyChannel: 'both' });
        assert.ok(calls.checks.every(call => call.force === false));
        assert.ok(calls.checks.every(call => call.triggerNotification === true));

        await waitFor(() => notifications.length >= 1, 'expected an update notification');
        assert.equal(notifications[0].version, '0.9.1');
        assert.equal(notifications[0].tag, 'momijineko-v0.9.1');
        assert.equal(notifications[0].releaseUrl, buildReleaseUrl('momijineko-v0.9.1'));
        assert.equal(notifications[0].currentVersion, '0.9.0');
    } finally {
        check.stop();
        restore();
    }
});

test('manual native checks default to no notification trigger', async () => {
    const calls = [];
    const plugin = {
        async checkForUpdate(payload) {
            calls.push(payload);
            return { status: 'up_to_date', currentVersion: '0.9.1' };
        }
    };
    const restore = installNative(plugin);
    const notifications = [];
    const check = useUpdateCheck(note => notifications.push(note), { getChannel: () => 'stable' });
    try {
        const result = await check.checkNow({ force: true });
        assert.equal(result.status, 'up_to_date');
        assert.deepEqual(calls, [{ force: true, triggerNotification: false }]);
        assert.deepEqual(notifications, []);
    } finally {
        check.stop();
        restore();
    }
});

test('native notify mode system stays silent', async () => {
    const calls = [];
    const plugin = {
        async checkForUpdate(payload) {
            calls.push(payload);
            return {
                status: 'update_available',
                currentVersion: '0.9.0',
                latestVersion: '0.9.1',
                latestTag: 'momijineko-v0.9.1',
                releaseUrl: buildReleaseUrl('momijineko-v0.9.1')
            };
        }
    };
    const restore = installNative(plugin);
    const notifications = [];
    const check = useUpdateCheck(note => notifications.push(note), {
        getChannel: () => 'stable',
        getNotifyChannel: () => 'system'
    });
    try {
        const result = await check.checkNow({ force: true });
        assert.equal(result.status, 'update_available');
        assert.equal(calls[0].triggerNotification, false);
        assert.deepEqual(notifications, []);
    } finally {
        check.stop();
        restore();
    }
});

test('web channel off never requests the GitHub API', async () => {
    const restore = installWebDocument();
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = () => {
        fetchCalls += 1;
        throw new Error('unexpected fetch');
    };
    const states = [];
    const check = useUpdateCheck(() => {}, {
        intervalMs: 60_000,
        getChannel: () => 'off',
        onStateChange: state => states.push(state)
    });
    try {
        const result = await check.checkNow({ force: true });
        assert.equal(result.status, 'disabled');
        assert.equal(fetchCalls, 0);
        assert.equal(states.length, 1);
        assert.equal(states[0].status, 'disabled');
    } finally {
        check.stop();
        globalThis.fetch = originalFetch;
        restore();
    }
});

test('release URLs reject encoded traversal and non-canonical forms', () => {
    const valid = buildReleaseUrl('momijineko-v0.9.1');
    assert.equal(valid, 'https://github.com/momijineko/RP-Hub/releases/tag/momijineko-v0.9.1');

    const invalid = [
        'https://github.com/momijineko/RP-Hub/releases/tag/%2e%2e%2fmomijineko-v0.9.1',
        'https://github.com/momijineko/RP-Hub/releases/tag/momijineko-v0.9.1%2F..%2F..%2Fevil',
        'https://github.com/momijineko/RP-Hub/releases/tag/momijineko-v0.9.1/../momijineko-v0.9.1',
        'https://github.com/momijineko/RP-Hub/releases/tag/momijineko-v0.9.1/.',
        'https://github.com/momijineko/RP-Hub/releases/tag/momijineko-v0.9.1?channel=dev',
        'https://github.com/momijineko/RP-Hub/releases/tag/momijineko-v0.9.1#readme',
        'https://github.com:443/momijineko/RP-Hub/releases/tag/momijineko-v0.9.1',
        'https://github.com:8443/momijineko/RP-Hub/releases/tag/momijineko-v0.9.1',
        'https://user@github.com/momijineko/RP-Hub/releases/tag/momijineko-v0.9.1',
        'http://github.com/momijineko/RP-Hub/releases/tag/momijineko-v0.9.1',
        'https://evil.example/momijineko/RP-Hub/releases/tag/momijineko-v0.9.1',
        'https://github.com.evil.example/momijineko/RP-Hub/releases/tag/momijineko-v0.9.1',
        'https://github.com/momijineko\\RP-Hub\\releases\\tag\\momijineko-v0.9.1',
        `${valid}/`,
        'https://github.com/momijineko/RP-Hub/releases/tag/momijineko-v10000.0.0',
        'https://github.com/momijineko/RP-Hub/releases/tag/momijineko-v0.1000.0'
    ];
    for (const value of invalid) {
        assert.equal(isSafeReleaseUrl(value), false, `expected ${value} to be rejected`);
    }

    assert.equal(buildReleaseUrl('momijineko-v0.1000.0'), '');
    assert.equal(buildReleaseUrl('not-a-tag'), '');
});

test('versions outside the Android encodable range are rejected', () => {
    assert.ok(parseVersion('1049.999.999'));
    assert.ok(parseVersion('0.999.999-dev'));
    // mobile/android-version.mjs refuses a versionCode above 2_100_000_000, so 1050.0.0 cannot ship.
    assert.equal(parseVersion('1050.0.0'), null);
    assert.equal(parseVersion('1050.0.0-dev'), null);
    for (const invalid of ['0.1000.0', '0.0.1000', '10000.0.0', '10000.0.0-dev', '9999.999.999']) {
        assert.equal(parseVersion(invalid), null, `expected ${invalid} to be rejected`);
    }
    for (const invalid of [
        'momijineko-v0.1000.0', 'momijineko-v10000.0.0', 'momijineko-v0.0.1000',
        'momijineko-v1050.0.0'
    ]) {
        assert.equal(parseVersionTag(invalid), null, `expected ${invalid} to be rejected`);
    }
    assert.ok(Number.isNaN(compareVersions('0.1000.0', '1.0.0')));
    assert.equal(isNewer('0.1000.0', '1.0.0'), false);
    assert.equal(isNewer('1.0.0', '0.1000.0'), false);
});

test('dismissed tags normalise legacy bare versions', () => {
    assert.equal(normalizeDismissedTag('0.9.1'), 'momijineko-v0.9.1');
    assert.equal(normalizeDismissedTag('0.9.1-dev'), 'momijineko-v0.9.1-dev');
    assert.equal(normalizeDismissedTag(' momijineko-v0.9.1 '), 'momijineko-v0.9.1');
    assert.equal(normalizeDismissedTag('0.1000.0'), '');
    assert.equal(normalizeDismissedTag('not-a-tag'), '');
    assert.equal(normalizeDismissedTag(null), '');
});

test('startup resolves the dev default once and syncs a single settings payload', async () => {
    const store = new Map([['rphub:dismissed-release:momijineko', '0.9.1']]);
    globalThis.localStorage = {
        getItem: key => (store.has(key) ? store.get(key) : null),
        setItem: (key, value) => store.set(key, String(value)),
        removeItem: key => store.delete(key)
    };
    const calls = { appInfo: 0, settings: [], checks: [] };
    const plugin = {
        async getAppInfo() {
            calls.appInfo += 1;
            return { versionName: '0.9.1-dev', versionCode: 9001, buildFlavor: 'dev', platform: 'android' };
        },
        async setSettings(payload) {
            calls.settings.push(payload);
            return payload;
        },
        async checkForUpdate(payload) {
            calls.checks.push(payload);
            return { status: 'up_to_date', currentVersion: '0.9.1-dev' };
        }
    };
    const restore = installNative(plugin);
    const appInfos = [];
    const initialChannels = [];
    const check = useUpdateCheck(() => {}, {
        intervalMs: 60_000,
        onAppInfo: info => appInfos.push(info),
        onInitialChannel: payload => initialChannels.push(payload)
    });
    try {
        check();
        await waitFor(() => calls.checks.length >= 1, 'expected the first foreground check');
        assert.equal(calls.appInfo, 1);
        assert.equal(store.get('rphub:dismissed-release:momijineko'), 'momijineko-v0.9.1');
        assert.equal(calls.settings.length, 1);
        assert.deepEqual(calls.settings[0], {
            channel: 'dev', notifyChannel: 'both', dismissedTag: 'momijineko-v0.9.1'
        });
        assert.equal(initialChannels[0].channel, 'dev');
        assert.equal(initialChannels[0].selected, false);
        assert.equal(appInfos[0].versionName, '0.9.1-dev');
        // The prop watcher resends the resolved values; identical payloads must not be written again.
        await check.syncNativeSettings({ channel: 'dev', notifyChannel: 'both' });
        assert.equal(calls.settings.length, 1);
    } finally {
        check.stop();
        restore();
        delete globalThis.localStorage;
    }
});

test('a manual native check is not swallowed by an in-flight automatic check', async () => {
    let resolveAutomatic;
    const calls = [];
    const plugin = {
        checkForUpdate(payload) {
            calls.push(payload);
            if (!payload.force) return new Promise(resolve => { resolveAutomatic = resolve; });
            return Promise.resolve({ status: 'up_to_date', currentVersion: '0.9.1' });
        }
    };
    const restore = installNative(plugin);
    const states = [];
    const notifications = [];
    const check = useUpdateCheck(note => notifications.push(note), {
        intervalMs: 60_000,
        getChannel: () => 'stable',
        onStateChange: state => states.push(state)
    });
    try {
        const automatic = check.checkNow({ force: false });
        await waitFor(() => calls.length === 1, 'expected the automatic check to start');
        const manual = await check.checkNow({ force: true });
        assert.equal(manual.status, 'up_to_date');
        assert.deepEqual(calls[1], { force: true, triggerNotification: false });
        resolveAutomatic({
            status: 'update_available',
            currentVersion: '0.9.0',
            latestVersion: '0.9.1',
            latestTag: 'momijineko-v0.9.1'
        });
        assert.equal(await automatic, null);
        assert.deepEqual(states.map(state => state.status), ['up_to_date']);
        assert.deepEqual(notifications, []);
    } finally {
        check.stop();
        restore();
    }
});

test('switching channels discards stale replies and tracks nextCheck per channel', async () => {
    let activeChannel = 'stable';
    let callCount = 0;
    const plugin = {
        async checkForUpdate() {
            callCount += 1;
            if (activeChannel === 'stable') {
                await delay(40);
                return {
                    status: 'update_available',
                    currentVersion: '0.9.0',
                    latestVersion: '0.9.1',
                    latestTag: 'momijineko-v0.9.1',
                    releaseUrl: buildReleaseUrl('momijineko-v0.9.1')
                };
            }
            return {
                status: 'update_available',
                currentVersion: '0.9.0',
                latestVersion: '0.9.2-dev',
                latestTag: 'momijineko-v0.9.2-dev',
                releaseUrl: buildReleaseUrl('momijineko-v0.9.2-dev')
            };
        }
    };
    const restore = installNative(plugin);
    const states = [];
    const notifications = [];
    const check = useUpdateCheck(note => notifications.push(note), {
        intervalMs: 60_000,
        getChannel: () => activeChannel,
        onStateChange: state => states.push(state)
    });
    try {
        const stale = check.checkNow({ force: false });
        await waitFor(() => callCount === 1, 'expected the stable check to start');
        activeChannel = 'dev';
        const result = await check.checkNow({ force: true });
        assert.equal(callCount, 2);
        assert.equal(result.latestTag, 'momijineko-v0.9.2-dev');
        assert.equal(result.releaseUrl, buildReleaseUrl('momijineko-v0.9.2-dev'));
        assert.equal(await stale, null);
        await delay(60);
        assert.deepEqual(states.map(state => state.latestTag), ['momijineko-v0.9.2-dev']);
        assert.deepEqual(notifications.map(note => note.tag), ['momijineko-v0.9.2-dev']);

        // Switching back keeps the stable channel's own nextCheck window (never advanced by dev).
        activeChannel = 'stable';
        assert.equal(await check.checkNow({ force: false }), null);
        assert.equal(callCount, 2);
    } finally {
        check.stop();
        restore();
    }
});

test('nextCheck waits are tracked per channel', async () => {
    let activeChannel = 'stable';
    const channels = [];
    const plugin = {
        async checkForUpdate() {
            channels.push(activeChannel);
            return { status: 'up_to_date', currentVersion: '0.9.0' };
        }
    };
    const restore = installNative(plugin);
    const check = useUpdateCheck(() => {}, {
        intervalMs: 60_000,
        getChannel: () => activeChannel
    });
    try {
        const stable = await check.checkNow({ force: false });
        assert.equal(stable.status, 'up_to_date');
        activeChannel = 'dev';
        // The stable channel's future nextCheck must not throttle the dev channel.
        const dev = await check.checkNow({ force: false });
        assert.equal(dev.status, 'up_to_date');
        assert.deepEqual(channels, ['stable', 'dev']);
        activeChannel = 'stable';
        assert.equal(await check.checkNow({ force: false }), null);
        assert.deepEqual(channels, ['stable', 'dev']);
    } finally {
        check.stop();
        restore();
    }
});

test('stop() drops replies from in-flight native checks', async () => {
    let resolveCheck;
    const plugin = {
        checkForUpdate() {
            return new Promise(resolve => { resolveCheck = resolve; });
        }
    };
    const restore = installNative(plugin);
    const states = [];
    const notifications = [];
    const check = useUpdateCheck(note => notifications.push(note), {
        getChannel: () => 'stable',
        onStateChange: state => states.push(state)
    });
    try {
        const pending = check.checkNow({ force: true });
        await waitFor(() => typeof resolveCheck === 'function', 'expected the native check to start');
        check.stop();
        resolveCheck({
            status: 'update_available',
            currentVersion: '0.9.0',
            latestVersion: '0.9.2',
            latestTag: 'momijineko-v0.9.2'
        });
        assert.equal(await pending, null);
        assert.deepEqual(states, []);
        assert.deepEqual(notifications, []);
    } finally {
        check.stop();
        restore();
    }
});

test('stop() aborts an in-flight web request without reporting a timeout', async () => {
    const restore = installWebDocument();
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (url, { signal } = {}) => {
        fetchCalls += 1;
        return new Promise((resolve, reject) => {
            signal?.addEventListener('abort', () => {
                const error = new Error('aborted');
                error.name = 'AbortError';
                reject(error);
            });
        });
    };
    const states = [];
    const check = useUpdateCheck(() => {}, {
        intervalMs: 60_000,
        getChannel: () => 'stable',
        onStateChange: state => states.push(state)
    });
    try {
        const pending = check.checkNow({ force: true });
        await waitFor(() => fetchCalls === 1, 'expected the web request to start');
        check.stop();
        assert.equal(await pending, null);
        assert.deepEqual(states, []);
    } finally {
        check.stop();
        globalThis.fetch = originalFetch;
        restore();
    }
});

test('web requests still report real timeouts', async () => {
    const restore = installWebDocument();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (url, { signal } = {}) => new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
        });
    });
    const states = [];
    const check = useUpdateCheck(() => {}, {
        intervalMs: 60_000,
        timeoutMs: 20,
        getChannel: () => 'stable',
        onStateChange: state => states.push(state)
    });
    try {
        const result = await check.checkNow({ force: true });
        assert.equal(result.status, 'error');
        assert.equal(result.message, 'Request timed out');
        assert.deepEqual(states.map(state => state.message), ['Request timed out']);
    } finally {
        check.stop();
        globalThis.fetch = originalFetch;
        restore();
    }
});

test('a web cache hit never leaves a completed request that answers later polls', async () => {
    const restoreDocument = installWebDocument();
    const originalFetch = globalThis.fetch;
    const originalNow = Date.now;
    const store = new Map();
    globalThis.localStorage = {
        getItem: key => (store.has(key) ? store.get(key) : null),
        setItem: (key, value) => store.set(key, String(value)),
        removeItem: key => store.delete(key)
    };
    let clock = originalNow();
    Date.now = () => clock;
    let fetchCalls = 0;
    globalThis.fetch = async () => {
        fetchCalls += 1;
        return {
            ok: true,
            status: 200,
            json: async () => ({ tag_name: 'momijineko-v0.9.2', prerelease: false })
        };
    };
    store.set('rphub:github-release:momijineko', JSON.stringify({
        time: clock - 60_000,
        version: '0.9.1',
        tag: 'momijineko-v0.9.1',
        isPrerelease: false
    }));
    const check = useUpdateCheck(() => {}, { intervalMs: 60_000, getChannel: () => 'stable' });
    try {
        const cached = await check.checkNow({ force: false });
        assert.equal(cached.latestVersion, '0.9.1');
        assert.equal(fetchCalls, 0, 'the fresh cache must answer the first poll');
        // The cache expires after DEFAULT_INTERVAL (30 min). A leaked completed entry used to
        // answer every later poll from memory, so no request was ever made again.
        clock += 31 * 60_000;
        const fetched = await check.checkNow({ force: false });
        assert.equal(fetchCalls, 1, 'a stale cache must trigger a new fetch');
        assert.equal(fetched.latestVersion, '0.9.2');
    } finally {
        check.stop();
        Date.now = originalNow;
        globalThis.fetch = originalFetch;
        delete globalThis.localStorage;
        restoreDocument();
    }
});

test('a check waiting for a pending settings write is dropped when the channel switches', async () => {
    let activeChannel = 'stable';
    let nativeChannel = 'stable';
    let releaseSettings;
    const settingsGate = new Promise(resolve => { releaseSettings = resolve; });
    const calls = [];
    const plugin = {
        setSettings(payload) {
            // The native side only observes the write once it completes.
            return settingsGate.then(() => {
                nativeChannel = payload.channel;
                return payload;
            });
        },
        async checkForUpdate() {
            calls.push(nativeChannel);
            await delay(20);
            if (nativeChannel === 'stable') {
                return {
                    status: 'update_available',
                    currentVersion: '0.9.0',
                    latestVersion: '0.9.1',
                    latestTag: 'momijineko-v0.9.1',
                    releaseUrl: buildReleaseUrl('momijineko-v0.9.1')
                };
            }
            return {
                status: 'update_available',
                currentVersion: '0.9.0',
                latestVersion: '0.9.2-dev',
                latestTag: 'momijineko-v0.9.2-dev',
                releaseUrl: buildReleaseUrl('momijineko-v0.9.2-dev')
            };
        }
    };
    const restore = installNative(plugin);
    const states = [];
    const check = useUpdateCheck(() => {}, {
        intervalMs: 60_000,
        getChannel: () => activeChannel,
        onStateChange: state => states.push(state)
    });
    try {
        const sync = check.syncNativeSettings({ channel: 'stable', notifyChannel: 'both' });
        const pending = check.checkNow({ force: false });
        await delay(10);
        // The user switches while the stable settings write is still in flight.
        activeChannel = 'dev';
        check.invalidateChannel('dev');
        releaseSettings();
        await sync;
        assert.equal(await pending, null);
        assert.deepEqual(calls, [], 'the abandoned check must not ask native for the stable channel');
        assert.deepEqual(states, []);

        // The dev channel answers with its own release and nothing from stable leaks in.
        await check.syncNativeSettings({ channel: 'dev', notifyChannel: 'both' });
        const result = await check.checkNow({ force: true });
        assert.equal(result.latestTag, 'momijineko-v0.9.2-dev');
        assert.deepEqual(calls, ['dev']);
        assert.deepEqual(states.map(state => state.latestTag), ['momijineko-v0.9.2-dev']);
    } finally {
        check.stop();
        restore();
    }
});

test('visibilitychange before the startup sync never starts a native check', async () => {
    const listeners = new Map();
    globalThis.document = {
        hidden: false,
        addEventListener: (type, handler) => { listeners.set(type, handler); },
        removeEventListener: type => { listeners.delete(type); },
        querySelector: () => null
    };
    let releaseAppInfo;
    let releaseSettings;
    const calls = [];
    const plugin = {
        getAppInfo() {
            return new Promise(resolve => {
                releaseAppInfo = () => resolve({ versionName: '0.9.1-dev', versionCode: 9001 });
            });
        },
        setSettings() {
            return new Promise(resolve => { releaseSettings = () => resolve({}); });
        },
        async checkForUpdate(payload) {
            calls.push(payload);
            return { status: 'up_to_date', currentVersion: '0.9.1-dev' };
        }
    };
    const restore = installNative(plugin);
    const check = useUpdateCheck(() => {}, { intervalMs: 60_000, getChannel: () => 'dev' });
    try {
        check();
        await waitFor(() => typeof releaseAppInfo === 'function', 'expected the startup getAppInfo');
        const onVisibilityChange = listeners.get('visibilitychange');
        assert.equal(typeof onVisibilityChange, 'function');
        onVisibilityChange();
        await delay(10);
        assert.deepEqual(calls, [], 'a foreground check must wait for the app info');

        releaseAppInfo();
        await waitFor(() => typeof releaseSettings === 'function', 'expected the startup setSettings');
        onVisibilityChange();
        await delay(10);
        assert.deepEqual(calls, [], 'a foreground check must wait for the initial settings write');

        releaseSettings();
        await waitFor(() => calls.length === 1, 'expected exactly one startup check');
        onVisibilityChange();
        await delay(10);
        assert.equal(calls.length, 1, 'the foreground check reuses the startup check window');
    } finally {
        check.stop();
        restore();
        delete globalThis.document;
    }
});

test('getNativeUpdater lazily registers RPHubUpdater on Android and stays null on iOS without a plugin', () => {
    const prevWindow = globalThis.window;
    let registerCalls = 0;
    const proxy = { getAppInfo: async () => ({}) };
    globalThis.window = {
        Capacitor: {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: {},
            registerPlugin(name) {
                assert.equal(name, 'RPHubUpdater');
                registerCalls += 1;
                return proxy;
            }
        }
    };
    try {
        assert.equal(isNativeUpdaterAvailable(), true);
        assert.equal(getNativeUpdater(), proxy);
        assert.equal(getNativeUpdater(), proxy);
        assert.equal(registerCalls, 1);

        globalThis.window = {
            Capacitor: {
                isNativePlatform: () => true,
                getPlatform: () => 'ios',
                isPluginAvailable: () => false,
                Plugins: {},
                registerPlugin() {
                    throw new Error('registerPlugin must not be called on iOS without a native implementation');
                }
            }
        };
        assert.equal(isNativeUpdaterAvailable(), false);
        assert.equal(getNativeUpdater(), null);
    } finally {
        if (prevWindow === undefined) delete globalThis.window;
        else globalThis.window = prevWindow;
    }
});

test('useUpdateCheck prefers explicit stored channel value in UPDATE_CHANNEL_SELECTED_KEY', async () => {
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevLocalStorage = globalThis.localStorage;
    const prevFetch = globalThis.fetch;
    const storage = new Map([[UPDATE_CHANNEL_SELECTED_KEY, 'off']]);
    const localStorageMock = {
        getItem: key => (storage.has(key) ? storage.get(key) : null),
        setItem: (key, value) => storage.set(key, String(value)),
        removeItem: key => storage.delete(key)
    };
    let fetchCalls = 0;
    globalThis.localStorage = localStorageMock;
    globalThis.window = {
        RPHubLatestUpdate: { forkVersion: '0.9.1' },
        localStorage: localStorageMock
    };
    globalThis.document = {
        hidden: false,
        querySelector: () => ({ content: 'github' }),
        addEventListener: () => {},
        removeEventListener: () => {}
    };
    globalThis.fetch = async () => {
        fetchCalls += 1;
        throw new Error('fetch should not run when stored channel is off');
    };
    const states = [];
    const check = useUpdateCheck(() => {}, {
        getChannel: () => 'stable',
        onStateChange: state => states.push(state)
    });
    try {
        check();
        await delay(10);
        assert.equal(fetchCalls, 0);
        assert.equal(states.at(-1)?.status, 'disabled');
    } finally {
        check.stop();
        if (prevWindow === undefined) delete globalThis.window;
        else globalThis.window = prevWindow;
        if (prevDocument === undefined) delete globalThis.document;
        else globalThis.document = prevDocument;
        if (prevLocalStorage === undefined) delete globalThis.localStorage;
        else globalThis.localStorage = prevLocalStorage;
        if (prevFetch === undefined) delete globalThis.fetch;
        else globalThis.fetch = prevFetch;
    }
});
