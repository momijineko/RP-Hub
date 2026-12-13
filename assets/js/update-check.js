// Compare published fork releases only. The upstream version and announcement ID are independent.
(function () {
    const releaseApi = 'https://api.github.com/repos/momijineko/RP-Hub/releases/latest';
    const interval = 30 * 60_000;
    const cacheKey = 'rphub:github-release:momijineko';
    const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
    const isNewer = (version, current) => {
        if (!versionPattern.test(version) || !versionPattern.test(current)) return false;
        const next = version.split('.').map(Number);
        const previous = current.split('.').map(Number);
        const index = next.findIndex((part, i) => part !== previous[i]);
        return index !== -1 && next[index] > previous[index];
    };

    const useUpdateCheck = notify => {
        const current = window.RPHubLatestUpdate.forkVersion;
        let notified = current;
        let timer = null;
        let nextCheck = 0;
        let request = null;

        const check = async () => {
            const now = Date.now();
            if (document.hidden || request || now < nextCheck) return;
            nextCheck = now + interval;
            let version;
            try {
                const cached = JSON.parse(localStorage.getItem(cacheKey));
                if (cached && now >= cached.time && now - cached.time < interval) {
                    version = cached.version;
                    nextCheck = cached.time + interval;
                }
            } catch { /* Storage may be disabled. */ }
            if (!version) {
                request = new AbortController();
                const timeout = setTimeout(() => request.abort(), 10_000);
                try {
                    const response = await fetch(releaseApi, {
                        signal: request.signal, credentials: 'omit', referrerPolicy: 'no-referrer'
                    });
                    if (!response.ok) return;
                    const release = await response.json();
                    if (release.draft || release.prerelease || !release.tag_name?.startsWith('momijineko-v')) return;
                    version = release.tag_name.slice('momijineko-v'.length);
                    if (!versionPattern.test(version)) return;
                    try {
                        localStorage.setItem(cacheKey, JSON.stringify({ time: now, version }));
                    } catch { /* Keep checking even without persistent storage. */ }
                } catch {
                    return; // Offline, timed out or rate limited.
                } finally {
                    clearTimeout(timeout);
                    request = null;
                }
            }
            if (typeof version === 'string' && isNewer(version, notified)) {
                notified = version;
                notify(version);
            }
        };

        Vue.onBeforeUnmount(() => {
            clearInterval(timer);
            request?.abort();
            document.removeEventListener('visibilitychange', check);
        });
        return () => {
            if (timer !== null || document.querySelector('meta[name="rphub-update-check"]')?.content !== 'github') return;
            timer = setInterval(check, interval);
            document.addEventListener('visibilitychange', check);
            check();
        };
    };

    window.RPHubUpdateCheck = Object.freeze({ useUpdateCheck });
})();
