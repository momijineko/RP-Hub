// Compare published fork releases only. The upstream version and announcement ID are independent.
(function () {
    const TAG_PREFIX = 'momijineko-v';
    const GITHUB_API_BASE = 'https://api.github.com/repos/momijineko/RP-Hub/releases';
    const DEFAULT_INTERVAL = 30 * 60_000;
    const REQUEST_TIMEOUT = 10_000;
    const MAX_MAJOR = 9999;
    const MAX_MINOR = 999;
    const MAX_PATCH = 999;
    // Mirrors mobile/android-version.mjs: the encoded versionCode must stay inside Android's int range.
    const MAX_VERSION_CODE = 2_100_000_000;
    const UPDATE_CHANNEL_SELECTED_KEY = 'rphub:update-channel-selected:momijineko';
    const DISMISSED_RELEASE_KEY = 'rphub:dismissed-release:momijineko';
    const CACHE_KEYS = {
        stable: 'rphub:github-release:momijineko',
        dev: 'rphub:github-release:momijineko:dev'
    };
    const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-dev)?$/;
    const TAG_PATTERN = /^momijineko-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-dev)?$/;
    const SAFE_RELEASE_PATH_PATTERN = /^\/momijineko\/RP-Hub\/releases\/tag\/momijineko-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-dev)?$/;
    const VALID_CHANNELS = new Set(['stable', 'dev', 'off']);
    const VALID_NOTIFY_CHANNELS = new Set(['both', 'in-app', 'system']);

    const getRoot = () => (typeof window !== 'undefined' ? window : globalThis);
    const getDocument = () => (typeof document !== 'undefined' ? document : null);
    const getStorage = () => {
        try {
            const storage = getRoot()?.localStorage;
            return storage || (typeof localStorage !== 'undefined' ? localStorage : null);
        } catch {
            return null;
        }
    };

    const isVersionInRange = (major, minor, patch) => major <= MAX_MAJOR
        && minor <= MAX_MINOR && patch <= MAX_PATCH;

    // Same formula as mobile/android-version.mjs so JS and the APK agree on which versions exist.
    const toVersionCode = (base, isDev) => (base <= 4000 ? base + 1 : base * 2 + (isDev ? 1 : 2));

    const parseVersion = version => {
        if (typeof version !== 'string') return null;
        const match = VERSION_PATTERN.exec(version);
        if (!match) return null;
        const major = Number(match[1]);
        const minor = Number(match[2]);
        const patch = Number(match[3]);
        if (!isVersionInRange(major, minor, patch)) return null;
        const isDev = Boolean(match[4]);
        const base = major * 1_000_000 + minor * 1_000 + patch;
        if (toVersionCode(base, isDev) > MAX_VERSION_CODE) return null;
        const rank = base * 2 + (isDev ? 1 : 2);
        return { version, major, minor, patch, isDev, rank };
    };

    const parseVersionTag = tag => {
        if (typeof tag !== 'string') return null;
        const match = TAG_PATTERN.exec(tag);
        if (!match) return null;
        const major = Number(match[1]);
        const minor = Number(match[2]);
        const patch = Number(match[3]);
        if (!isVersionInRange(major, minor, patch)) return null;
        const isDev = Boolean(match[4]);
        const base = major * 1_000_000 + minor * 1_000 + patch;
        if (toVersionCode(base, isDev) > MAX_VERSION_CODE) return null;
        const rank = base * 2 + (isDev ? 1 : 2);
        return {
            version: `${major}.${minor}.${patch}${isDev ? '-dev' : ''}`,
            tag,
            major,
            minor,
            patch,
            isDev,
            rank
        };
    };

    const compareVersions = (a, b) => {
        const left = parseVersion(a);
        const right = parseVersion(b);
        if (!left || !right) return NaN;
        return left.rank - right.rank;
    };

    const isNewer = (version, current) => {
        const diff = compareVersions(version, current);
        return Number.isFinite(diff) && diff > 0;
    };

    const getDefaultChannelForVersion = version => {
        if (typeof version !== 'string') return 'stable';
        return version.endsWith('-dev') || parseVersion(version)?.isDev ? 'dev' : 'stable';
    };

    const normalizeDismissedTag = value => {
        if (typeof value !== 'string') return '';
        const trimmed = value.trim();
        if (!trimmed) return '';
        const candidate = trimmed.startsWith(TAG_PREFIX) ? trimmed : `${TAG_PREFIX}${trimmed}`;
        return parseVersionTag(candidate)?.tag || '';
    };

    const buildReleaseUrl = tag => {
        const parsed = parseVersionTag(tag);
        return parsed ? `https://github.com/momijineko/RP-Hub/releases/tag/${parsed.tag}` : '';
    };

    const isSafeReleaseUrl = url => {
        if (typeof url !== 'string' || !url || url !== url.trim() || /\s/.test(url)) return false;
        if (url.includes('?') || url.includes('#')) return false;
        let parsed;
        try {
            parsed = new URL(url);
        } catch {
            return false;
        }
        if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') return false;
        if (parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash) return false;
        const authority = /^https:\/\/([^/?#]*)/i.exec(url);
        // Reject any explicit port (including the default 443, which URL drops) or user info.
        if (!authority || authority[1].includes('@') || authority[1].includes(':')) return false;
        const rawPath = url.slice(authority[0].length);
        if (rawPath !== parsed.pathname) return false;
        if (rawPath.includes('%') || rawPath.includes('..') || rawPath.includes('\\')) return false;
        if (!SAFE_RELEASE_PATH_PATTERN.test(parsed.pathname)) return false;
        return Boolean(parseVersionTag(parsed.pathname.slice(parsed.pathname.lastIndexOf('/') + 1)));
    };

    const selectLatestRelease = (releases, channel = 'stable') => {
        if (channel !== 'stable' && channel !== 'dev') return null;
        const list = Array.isArray(releases) ? releases : (releases && typeof releases === 'object' ? [releases] : []);
        let best = null;
        let bestRank = -Infinity;
        for (const item of list) {
            if (!item || typeof item !== 'object' || item.draft) continue;
            const parsed = parseVersionTag(item.tag_name);
            if (!parsed) continue;
            if (channel === 'stable' && (item.prerelease || parsed.isDev)) continue;
            if (parsed.rank <= bestRank) continue;
            bestRank = parsed.rank;
            best = {
                version: parsed.version,
                tag: parsed.tag,
                // Never trust a server-provided URL: rebuild it from the validated tag.
                releaseUrl: buildReleaseUrl(parsed.tag),
                isPrerelease: Boolean(item.prerelease),
                publishedAt: item.published_at ?? item.publishedAt ?? null
            };
        }
        return best;
    };

    let cachedRegisteredPlugin = null;
    let cachedCapacitorRef = null;

    const resolveNativeUpdater = () => {
        try {
            const w = typeof window !== 'undefined' ? window : undefined;
            const cap = w?.Capacitor;
            if (!cap?.isNativePlatform?.()) return null;
            if (cap.Plugins?.RPHubUpdater) return cap.Plugins.RPHubUpdater;
            const platform = typeof cap.getPlatform === 'function' ? cap.getPlatform() : '';
            const pluginAvailable = typeof cap.isPluginAvailable === 'function'
                ? cap.isPluginAvailable('RPHubUpdater')
                : false;
            // The local plugin only implements Android; keep iOS on the web checker when no native implementation exists.
            if (platform !== 'android' && !pluginAvailable) return null;
            if (typeof cap.registerPlugin === 'function') {
                if (cachedCapacitorRef !== cap || !cachedRegisteredPlugin) {
                    cachedCapacitorRef = cap;
                    cachedRegisteredPlugin = cap.registerPlugin('RPHubUpdater') || null;
                }
                return cachedRegisteredPlugin;
            }
            return null;
        } catch {
            return null;
        }
    };

    const isNativeUpdaterAvailable = () => Boolean(resolveNativeUpdater());

    const getNativeUpdater = () => resolveNativeUpdater();

    const useUpdateCheck = (notify, options = {}) => {
        const opts = options && typeof options === 'object' ? options : {};
        const intervalMs = Number.isFinite(opts.intervalMs) && opts.intervalMs >= 0 ? opts.intervalMs : DEFAULT_INTERVAL;
        const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : REQUEST_TIMEOUT;
        const notifyFn = typeof notify === 'function' ? notify : () => {};

        let timer = null;
        let started = false;
        let disposed = false;
        // Every request captures this counter. Bumping it discards results from earlier requests.
        let generation = 0;
        let lastCheckChannel = null;
        let appInfo = null;
        let currentVersion = getRoot()?.RPHubLatestUpdate?.forkVersion || '';
        let initializationPromise = null;
        // False until app info and the first native settings write are done; foreground checks wait for it.
        let startupReady = false;
        let lastSyncedSettings = null;
        const nextCheckByChannel = new Map();
        const lastNotifiedByChannel = new Map();
        const inFlight = new Set();
        // Serialise native settings writes so the startup sync and UI updates cannot race.
        let settingsQueue = Promise.resolve();

        const resolveChannel = () => {
            const candidate = typeof opts.getChannel === 'function' ? opts.getChannel() : undefined;
            if (VALID_CHANNELS.has(candidate)) return candidate;
            const version = appInfo?.versionName || currentVersion;
            if (version) return getDefaultChannelForVersion(version);
            return 'stable';
        };

        const resolveNotifyChannel = () => {
            const candidate = typeof opts.getNotifyChannel === 'function' ? opts.getNotifyChannel() : undefined;
            if (VALID_NOTIFY_CHANNELS.has(candidate)) return candidate;
            return getNativeUpdater() ? 'both' : 'in-app';
        };

        const readStoredChannel = () => {
            try {
                const value = getStorage()?.getItem(UPDATE_CHANNEL_SELECTED_KEY) || '';
                return VALID_CHANNELS.has(value) ? value : '';
            } catch {
                return '';
            }
        };

        const readChannelSelection = () => {
            try {
                return Boolean(getStorage()?.getItem(UPDATE_CHANNEL_SELECTED_KEY));
            } catch {
                return false;
            }
        };

        const readDismissedTag = () => {
            const storage = getStorage();
            let raw = '';
            try {
                raw = storage?.getItem(DISMISSED_RELEASE_KEY) || '';
            } catch {
                return '';
            }
            const normalized = normalizeDismissedTag(raw);
            if (normalized && normalized !== raw) {
                try {
                    storage?.setItem(DISMISSED_RELEASE_KEY, normalized);
                } catch { /* Migration is best-effort; the native value is still synced. */ }
            }
            return normalized;
        };

        const resolveInitialChannel = () => {
            const candidate = typeof opts.getChannel === 'function' ? opts.getChannel() : undefined;
            const storedChannel = readStoredChannel();
            const version = appInfo?.versionName || currentVersion;
            // Prefer an explicitly stored channel value (survives reloads before IndexedDB catches up).
            if (storedChannel) return storedChannel;
            // Only infer the default while the user has never picked a channel explicitly.
            if (!readChannelSelection() && version) return getDefaultChannelForVersion(version);
            if (VALID_CHANNELS.has(candidate)) return candidate;
            if (version) return getDefaultChannelForVersion(version);
            return 'stable';
        };

        const reportState = (result, requestGeneration) => {
            if (disposed) return null;
            if (requestGeneration !== undefined && requestGeneration !== generation) return null;
            try {
                opts.onStateChange?.(result);
            } catch { /* Keep the update flow running even if a UI listener fails. */ }
            return result;
        };

        const abortEntry = entry => {
            entry.cancelled = true;
            try {
                entry.controller?.abort();
            } catch { /* Abort is best-effort. */ }
        };

        const abortEntries = predicate => {
            for (const entry of inFlight) {
                if (!predicate || predicate(entry)) abortEntry(entry);
            }
        };

        const isEntryStale = entry => disposed
            || entry.cancelled
            || entry.generation !== generation
            || resolveChannel() !== entry.channel;

        const handleChannelChange = channel => {
            if (channel === lastCheckChannel) return false;
            lastCheckChannel = channel;
            if (inFlight.size === 0) return false;
            // Drop every reply that was requested before the switch; the new channel must not
            // inherit results, popups or back-off windows from the previous one.
            generation += 1;
            abortEntries();
            return true;
        };

        const resolveCheckChannel = () => {
            const channel = resolveChannel();
            handleChannelChange(channel);
            return channel;
        };

        const findAutoRequest = channel => {
            for (const entry of inFlight) {
                if (!entry.force && entry.channel === channel) return entry;
            }
            return null;
        };

        const normalizeNativeResult = result => {
            if (!result || typeof result !== 'object') return result;
            const normalized = { ...result };
            const parsed = parseVersionTag(result.latestTag ?? result.tag);
            if (parsed) {
                normalized.latestVersion = parsed.version;
                normalized.latestTag = parsed.tag;
                normalized.version = parsed.version;
                normalized.tag = parsed.tag;
                normalized.releaseUrl = buildReleaseUrl(parsed.tag);
                normalized.isPrerelease = typeof result.isPrerelease === 'boolean'
                    ? result.isPrerelease : parsed.isDev;
            } else if (normalized.releaseUrl !== undefined && !isSafeReleaseUrl(normalized.releaseUrl)) {
                delete normalized.releaseUrl;
            }
            return normalized;
        };

        const writeNativeSettings = payload => {
            const task = settingsQueue.then(async () => {
                if (disposed) return null;
                const plugin = getNativeUpdater();
                if (!plugin || typeof plugin.setSettings !== 'function') return null;
                if (lastSyncedSettings
                    && Object.keys(payload).every(key => lastSyncedSettings[key] === payload[key])) {
                    return null;
                }
                const result = await plugin.setSettings(payload);
                lastSyncedSettings = { ...(lastSyncedSettings || {}), ...payload };
                return result;
            }).catch(() => null);
            settingsQueue = task;
            return task;
        };

        const runNativeCheck = async ({ force = false, triggerNotification } = {}) => {
            if (disposed) return null;
            const plugin = getNativeUpdater();
            if (!plugin) return null;
            const channel = resolveCheckChannel();
            if (channel === 'off') {
                return reportState({ status: 'disabled', currentVersion, checkedAt: Date.now() });
            }
            if (!force) {
                const existing = findAutoRequest(channel);
                if (existing) return existing.promise;
            } else {
                // A manual check always runs; never let an older automatic check answer it.
                generation += 1;
                abortEntries();
            }
            const now = Date.now();
            if (!force && now < (nextCheckByChannel.get(channel) || 0)) return null;
            nextCheckByChannel.set(channel, now + intervalMs);

            const notifyMode = resolveNotifyChannel();
            const shouldTriggerNotification = typeof triggerNotification === 'boolean'
                ? triggerNotification
                : (!force && (notifyMode === 'both' || notifyMode === 'system'));
            const entry = {
                channel,
                force,
                generation,
                cancelled: false,
                controller: null,
                promise: null
            };
            let settled = false;
            entry.promise = (async () => {
                try {
                    // The native side reads the persisted channel, so a queued setSettings must land
                    // first. If the channel changes while we wait, this request is for a stale
                    // channel: drop it instead of asking native with outdated preferences.
                    await settingsQueue;
                    if (isEntryStale(entry)) return null;
                    // Re-read the notification mode after waiting on queued settings writes.
                    const currentNotifyMode = resolveNotifyChannel();
                    const resolvedTriggerNotification = typeof triggerNotification === 'boolean'
                        ? triggerNotification
                        : (!force && (currentNotifyMode === 'both' || currentNotifyMode === 'system'));
                    const result = await plugin.checkForUpdate({ force, triggerNotification: resolvedTriggerNotification });
                    if (isEntryStale(entry)) return null;
                    if (!result || typeof result !== 'object') return result || null;
                    if (typeof result.currentVersion === 'string' && result.currentVersion) {
                        currentVersion = result.currentVersion;
                    }
                    const normalized = normalizeNativeResult(result);
                    reportState(normalized);
                    // Re-read the notification mode when the check resolves so switching system -> in-app mid-flight still shows the popup.
                    if (normalized.status === 'update_available' && resolveNotifyChannel() !== 'system') {
                        const parsed = parseVersionTag(normalized.latestTag ?? normalized.tag);
                        if (parsed) {
                            notifyFn({
                                version: parsed.version,
                                tag: parsed.tag,
                                releaseUrl: buildReleaseUrl(parsed.tag),
                                isPrerelease: Boolean(normalized.isPrerelease),
                                currentVersion: normalized.currentVersion || currentVersion
                            });
                        }
                    }
                    return normalized;
                } catch (error) {
                    if (isEntryStale(entry)) return null;
                    return reportState({
                        status: 'error',
                        currentVersion,
                        checkedAt: Date.now(),
                        message: error?.message || String(error || 'Update check failed')
                    });
                } finally {
                    settled = true;
                    inFlight.delete(entry);
                }
            })();
            // A synchronously resolved check must never leave a completed entry in inFlight.
            if (!settled) inFlight.add(entry);
            return entry.promise;
        };

        const runWebCheck = async ({ force = false, channel: explicitChannel } = {}) => {
            if (disposed) return null;
            const doc = getDocument();
            if (doc?.querySelector('meta[name="rphub-update-check"]')?.content !== 'github') return null;
            const channel = VALID_CHANNELS.has(explicitChannel) ? explicitChannel : resolveCheckChannel();
            const checkedAt = Date.now();
            if (channel === 'off') {
                return reportState({ status: 'disabled', currentVersion, checkedAt });
            }
            if (!force) {
                const existing = findAutoRequest(channel);
                if (existing) return existing.promise;
            } else {
                generation += 1;
                abortEntries();
            }
            const now = Date.now();
            if (!force && now < (nextCheckByChannel.get(channel) || 0)) return null;

            const entry = {
                channel,
                force,
                generation,
                cancelled: false,
                controller: null,
                promise: null
            };
            let settled = false;
            entry.promise = (async () => {
                try {
                    const cacheKey = channel === 'dev' ? CACHE_KEYS.dev : CACHE_KEYS.stable;
                    const apiUrl = channel === 'dev' ? `${GITHUB_API_BASE}?per_page=15` : `${GITHUB_API_BASE}/latest`;
                    const storage = getStorage();
                    let release = null;
                    if (!force && storage) {
                        try {
                            const cached = JSON.parse(storage.getItem(cacheKey));
                            if (cached && now - cached.time < DEFAULT_INTERVAL && cached.time <= now + 60_000
                                && parseVersion(cached.version)) {
                                const parsed = parseVersionTag(cached.tag || `${TAG_PREFIX}${cached.version}`);
                                if (parsed) {
                                    release = {
                                        version: parsed.version,
                                        tag: parsed.tag,
                                        releaseUrl: buildReleaseUrl(parsed.tag),
                                        isPrerelease: Boolean(cached.isPrerelease),
                                        publishedAt: cached.publishedAt || null
                                    };
                                    nextCheckByChannel.set(channel, cached.time + intervalMs);
                                }
                            }
                        } catch { /* Storage may be disabled or hold invalid JSON. */ }
                    }

                    if (!release) {
                        nextCheckByChannel.set(channel, now + intervalMs);
                        if (typeof fetch !== 'function') {
                            return reportState({ status: 'error', currentVersion, checkedAt: Date.now(), message: 'fetch unavailable' });
                        }
                        const controller = new AbortController();
                        entry.controller = controller;
                        const timeout = setTimeout(() => controller.abort(), timeoutMs);
                        try {
                            const response = await fetch(apiUrl, {
                                signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer'
                            });
                            if (isEntryStale(entry)) return null;
                            if (response.status === 403 || response.status === 429) {
                                return reportState({
                                    status: 'rate_limited', currentVersion, checkedAt: Date.now(),
                                    message: `GitHub API rate limit (${response.status})`
                                });
                            }
                            if (!response.ok) {
                                return reportState({
                                    status: 'error', currentVersion, checkedAt: Date.now(),
                                    message: `GitHub API HTTP ${response.status}`
                                });
                            }
                            const data = await response.json();
                            if (isEntryStale(entry)) return null;
                            release = selectLatestRelease(data, channel);
                            if (!release) {
                                return reportState({ status: 'up_to_date', currentVersion, checkedAt: Date.now() });
                            }
                            try {
                                storage?.setItem(cacheKey, JSON.stringify({ time: Date.now(), ...release }));
                            } catch { /* Keep checking even without persistent storage. */ }
                        } catch (error) {
                            if (isEntryStale(entry)) return null;
                            return reportState({
                                status: 'error', currentVersion, checkedAt: Date.now(),
                                message: error?.name === 'AbortError' ? 'Request timed out' : (error?.message || String(error))
                            });
                        } finally {
                            clearTimeout(timeout);
                            if (entry.controller === controller) entry.controller = null;
                        }
                    }

                    if (isEntryStale(entry)) return null;
                    const updateAvailable = isNewer(release.version, currentVersion);
                    const result = {
                        status: updateAvailable ? 'update_available' : 'up_to_date',
                        currentVersion,
                        latestVersion: release.version,
                        latestTag: release.tag,
                        version: release.version,
                        tag: release.tag,
                        releaseUrl: release.releaseUrl,
                        isPrerelease: release.isPrerelease,
                        publishedAt: release.publishedAt,
                        checkedAt: Date.now()
                    };
                    reportState(result);
                    if (updateAvailable) {
                        const lastNotified = lastNotifiedByChannel.get(channel);
                        const comparisonBase = force || !lastNotified ? currentVersion : lastNotified;
                        if (isNewer(release.version, comparisonBase)) {
                            lastNotifiedByChannel.set(channel, release.version);
                            notifyFn({
                                version: release.version,
                                tag: release.tag,
                                releaseUrl: release.releaseUrl,
                                isPrerelease: release.isPrerelease,
                                currentVersion
                            });
                        }
                    }
                    return result;
                } finally {
                    settled = true;
                    inFlight.delete(entry);
                }
            })();
            // A cache hit resolves before this line runs; registering it would leak a finished entry
            // that every following poll reuses instead of fetching.
            if (!settled) inFlight.add(entry);
            return entry.promise;
        };

        const runCheck = options => {
            if (getNativeUpdater()) return runNativeCheck(options);
            return runWebCheck(options);
        };

        const onVisibilityChange = () => {
            const doc = getDocument();
            if (!doc || doc.hidden || disposed || !started) return;
            // Never race the startup sync: a check started before app info and the initial settings
            // settle could reach native while it still holds the previous channel.
            if (!startupReady) return;
            runCheck({ force: false }).catch(() => {});
        };

        const initializeNative = async plugin => {
            if (typeof plugin.getAppInfo === 'function') {
                try {
                    const info = await plugin.getAppInfo();
                    if (disposed || !started) return;
                    if (info) {
                        appInfo = info;
                        if (info.versionName) currentVersion = info.versionName;
                        try {
                            opts.onAppInfo?.(info);
                        } catch { /* A UI listener must not block startup. */ }
                    }
                } catch { /* App info is optional; fall back to forkVersion. */ }
            }
            if (disposed || !started) return;
            const selected = readChannelSelection();
            const channel = resolveInitialChannel();
            const notifyChannel = resolveNotifyChannel();
            // Normalise the legacy bare version stored by older builds and sync it to native.
            const dismissedTag = readDismissedTag();
            lastCheckChannel = channel;
            try {
                opts.onInitialChannel?.({ channel, selected });
            } catch { /* A UI listener must not block startup. */ }
            if (typeof plugin.setSettings !== 'function') return;
            const payload = { channel, notifyChannel };
            if (dismissedTag) payload.dismissedTag = dismissedTag;
            await writeNativeSettings(payload);
        };

        const start = () => {
            if (started) return start;
            started = true;
            disposed = false;
            startupReady = false;
            const doc = getDocument();
            doc?.addEventListener('visibilitychange', onVisibilityChange);
            timer = setInterval(() => {
                const currentDoc = getDocument();
                if (currentDoc?.hidden) return;
                runCheck({ force: false }).catch(() => {});
            }, intervalMs || DEFAULT_INTERVAL);

            const plugin = getNativeUpdater();
            if (plugin) {
                // Single startup boundary: app info, initial channel and native settings settle before
                // the first foreground check runs.
                initializationPromise = initializeNative(plugin);
                initializationPromise
                    .then(() => {
                        if (disposed || !started) return null;
                        startupReady = true;
                        return runNativeCheck({ force: false });
                    })
                    .catch(() => {});
            } else {
                const selected = readChannelSelection();
                const channel = resolveInitialChannel();
                lastCheckChannel = channel;
                try {
                    opts.onInitialChannel?.({ channel, selected });
                } catch { /* A UI listener must not block startup. */ }
                initializationPromise = Promise.resolve();
                startupReady = true;
                runWebCheck({ force: false, channel }).catch(() => {});
            }
            return start;
        };

        start.checkNow = (checkOptions = {}) => {
            const optsForCheck = checkOptions && typeof checkOptions === 'object' ? checkOptions : {};
            const force = typeof optsForCheck.force === 'boolean' ? optsForCheck.force : true;
            return runCheck({ force, triggerNotification: optsForCheck.triggerNotification });
        };

        // Called by the UI when the selected channel changes so stale replies are discarded.
        start.invalidateChannel = channel => handleChannelChange(
            VALID_CHANNELS.has(channel) ? channel : resolveChannel()
        );

        start.syncNativeSettings = async (patch = {}) => {
            if (disposed) return null;
            const plugin = getNativeUpdater();
            if (!plugin || typeof plugin.setSettings !== 'function') return null;
            const payload = {};
            if (VALID_CHANNELS.has(patch?.channel)) payload.channel = patch.channel;
            if (VALID_NOTIFY_CHANNELS.has(patch?.notifyChannel)) payload.notifyChannel = patch.notifyChannel;
            if (typeof patch?.dismissedTag === 'string') payload.dismissedTag = patch.dismissedTag;
            if (Object.keys(payload).length === 0) {
                payload.channel = resolveChannel();
                payload.notifyChannel = resolveNotifyChannel();
            }
            if (initializationPromise) {
                try {
                    await initializationPromise;
                } catch { /* Startup sync is best-effort. */ }
            }
            if (disposed) return null;
            return writeNativeSettings(payload);
        };

        start.stop = () => {
            started = false;
            disposed = true;
            generation += 1;
            if (timer !== null) clearInterval(timer);
            timer = null;
            abortEntries();
            inFlight.clear();
            nextCheckByChannel.clear();
            lastNotifiedByChannel.clear();
            lastCheckChannel = null;
            initializationPromise = null;
            startupReady = false;
            lastSyncedSettings = null;
            settingsQueue = Promise.resolve();
            getDocument()?.removeEventListener('visibilitychange', onVisibilityChange);
        };

        const VueRef = typeof Vue !== 'undefined' ? Vue : getRoot()?.Vue;
        if (VueRef && typeof VueRef.getCurrentInstance === 'function' && VueRef.getCurrentInstance()
            && typeof VueRef.onBeforeUnmount === 'function') {
            VueRef.onBeforeUnmount(start.stop);
        }
        return start;
    };

    const api = Object.freeze({
        TAG_PREFIX,
        UPDATE_CHANNEL_SELECTED_KEY,
        DISMISSED_RELEASE_KEY,
        parseVersion,
        parseVersionTag,
        compareVersions,
        isNewer,
        getDefaultChannelForVersion,
        normalizeDismissedTag,
        isSafeReleaseUrl,
        buildReleaseUrl,
        selectLatestRelease,
        isNativeUpdaterAvailable,
        getNativeUpdater,
        useUpdateCheck
    });

    if (typeof window !== 'undefined') window.RPHubUpdateCheck = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
