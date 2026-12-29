// Host-side projections. No runtime object, API configuration or host callback crosses the channel.
(function () {
    const roles = ['system', 'user', 'assistant'];
    const locations = ['before_char', 'after_char', 'global_note', 'global_note', 'at_depth', 'before_char', 'after_char'];
    const text = value => typeof value === 'string' ? value : '';
    function surface(card, user, presets, settings, isEnabled) {
        return {
            description: text(user.description),
            character: {
                description: text(card.description), personality: text(card.personality), scenario: text(card.scenario),
                mes_example: text(card.mes_example), creator_notes: text(card.creator_notes)
            },
            prompts: presets.map((p, i) => ({
                id: `rp-${i}`, name: text(p.name), enabled: isEnabled(p), content: text(p.content),
                role: roles.includes(p.role) ? p.role : 'system', position: { type: 'relative' }
            })),
            settings: { max_context: Number(settings.contextSize), temperature: Number(settings.temperature),
                should_stream: !!settings.stream },
            regex: (card.regexScripts || []).filter(rule => rule.scope !== 'global').map((rule, i) => {
                const entry = window.RPHubCardUtils.toRegexExportEntry(rule);
                const placements = Array.isArray(rule.placement)
                    ? rule.placement.map(Number).filter(n => [1, 2, 3, 5, 6].includes(n)) : [];
                return { id: text(rule.id) || `regex-${i}`, scriptName: text(entry.name),
                    findRegex: `/${entry.regex}/${entry.flags}`, replaceString: text(entry.replacement),
                    trimStrings: Array.isArray(rule.trimStrings) ? rule.trimStrings.filter(t => typeof t === 'string') : [],
                    placement: placements.length ? placements : entry.placement, disabled: entry.disabled, markdownOnly: entry.markdownOnly,
                    promptOnly: entry.promptOnly, runOnEdit: entry.runOnEdit,
                    minDepth: entry.minDepth, maxDepth: entry.maxDepth };
            })
        };
    }

    function originalBook(entries) {
        const taken = new Set(entries.map(e => e.uid).filter(Number.isInteger)), used = new Set();
        let next = 0;
        return entries.filter(e => e.scope !== 'global').map((entry, displayIndex) => {
            let uid = entry.uid;
            if (!Number.isInteger(uid) || uid < 0 || uid >= 1000000 || used.has(uid)) {
                while (taken.has(next)) next++;
                uid = next++;
            }
            used.add(uid);
            const position = locations.indexOf(entry.position);
            return {
                uid, displayIndex, comment: text(entry.comment), content: text(entry.content),
                disable: entry.enabled === false, constant: !!entry.constant, vectorized: false,
                key: (entry.keys || []).map(String), keysecondary: (entry.secondaryKeys || []).map(String),
                selectiveLogic: entry.selectiveLogic ?? 0, scanDepth: entry.scanDepth ?? null,
                position: position < 0 ? 4 : position, role: entry.tavernRole ?? 1,
                order: entry.order ?? 0, depth: entry.depth ?? 4, useProbability: entry.useProbability !== false,
                probability: entry.probability ?? 100, excludeRecursion: false, preventRecursion: false,
                delayUntilRecursion: false, sticky: null, cooldown: null, delay: null,
                group: '', groupOverride: false, groupWeight: 100
            };
        });
    }

    function check(value) {
        if (!value) throw Error('Invalid Tavern Helper data');
    }
    const integer = (n, max = 1000000) => Number.isInteger(n) && n >= 0 && n <= max;
    const keys = list => Array.isArray(list) && list.length <= 512 &&
        list.every(key => typeof key === 'string' && key.length <= 2048);
    function parseBook(json) {
        check(typeof json === 'string' && json.length <= 4000000);
        const rows = JSON.parse(json, (key, value) =>
            ['__proto__', 'prototype', 'constructor'].includes(key) ? undefined : value);
        check(Array.isArray(rows) && rows.length <= 4096);
        const seen = new Set();
        return rows.map(row => {
            const { uid, displayIndex, comment, content, disable, constant, key, keysecondary, selectiveLogic,
                position, depth, order, scanDepth, probability, useProbability } = row;
            const role = row.role ?? 0;
            check(integer(uid, 999999) && !seen.has(uid) && integer(displayIndex) && integer(position, 6)
                && integer(role, 2) && integer(depth) && Number.isSafeInteger(order)
                && (scanDepth === null || integer(scanDepth)) && Number.isFinite(probability)
                && probability >= 0 && probability <= 100 && integer(selectiveLogic, 3)
                && keys(key) && keys(keysecondary) && typeof comment === 'string' && typeof content === 'string'
                && typeof disable === 'boolean' && typeof constant === 'boolean' && !row.vectorized
                && !row.extra?.tavern_helper);
            seen.add(uid);
            // Preserve passive metadata for API round trips, never interpret it as host configuration.
            const result = { uid, displayIndex, comment, content, disable, constant, key, keysecondary,
                selectiveLogic, position, role, depth, order, scanDepth, probability, useProbability: !!useProbability };
            for (const field of ['extra', 'excludeRecursion', 'preventRecursion', 'delayUntilRecursion', 'sticky',
                'cooldown', 'delay', 'group', 'groupOverride', 'groupWeight', 'caseSensitive', 'matchWholeWords',
                'useGroupScoring', 'automationId']) {
                if (Object.hasOwn(row, field)) result[field] = row[field];
            }
            return result;
        }).sort((a, b) => a.displayIndex - b.displayIndex);
    }

    function projectBook(entries, book, original) {
        const locals = entries.filter(e => e.scope !== 'global');
        const originals = new Map(original.map((row, i) => [row.uid, { row, native: locals[i] }]));
        return entries.filter(e => e.scope === 'global').concat(book.map(entry => {
            const old = originals.get(entry.uid);
            const originalPosition = old?.row.position === entry.position && old.row.role === entry.role;
            // A script can replace either keyword list independently. Only compile unchanged original lists.
            const originalRegex = field => !!old?.native?.useRegex
                && JSON.stringify(old.row[field]) === JSON.stringify(entry[field]);
            return {
                uid: entry.uid, scope: 'character', comment: entry.comment, content: entry.content, enabled: !entry.disable,
                keys: entry.key, useRegex: originalRegex('key'), constant: entry.constant, order: entry.order, depth: entry.depth,
                scanDepth: entry.scanDepth, probability: entry.probability, useProbability: entry.useProbability,
                position: originalPosition ? old.native?.position ?? locations[entry.position] : locations[entry.position],
                tavern: { role: roles[entry.role], secondary: entry.keysecondary, logic: entry.selectiveLogic,
                    secondaryUseRegex: originalRegex('keysecondary') }
            };
        }));
    }

    function parseLibrary(json) {
        if (json == null) return { books: [], primary: 'card', additional: [], chat: null, global: [] };
        check(typeof json === 'string' && json.length <= 4000000);
        const { books, primary, additional, chat, global } = JSON.parse(json);
        check(Array.isArray(books) && books.length <= 16);
        const names = new Set(['card']);
        let total = 0;
        const normalized = books.map(({ name, entries }) => {
            check(typeof name === 'string' && name.trim() === name && name.length > 0 && name.length <= 128
                && !names.has(name) && !/[\u0000-\u001f]/.test(name));
            names.add(name);
            const rows = parseBook(JSON.stringify(entries));
            check((total += rows.length) <= 4096);
            return { name, entries: rows };
        });
        for (const list of [additional, global]) {
            check(Array.isArray(list) && list.length <= names.size && list.every(name => names.has(name))
                && list.length === new Set(list).size);
        }
        check((primary === null || names.has(primary)) && (chat === null || names.has(chat)));
        return { books: normalized, primary, additional, chat, global };
    }

    function projectLibrary(entries, book, original, library) {
        const active = new Set([library.primary, ...library.additional, library.chat, ...library.global]);
        const result = projectBook(entries, active.has('card') ? book : [], original);
        for (const item of library.books) {
            if (!active.has(item.name)) continue;
            // Named books have independent UID spaces and never inherit original regex or EJS privileges.
            result.push(...projectBook([], item.entries, []).map(row => ({ ...row, uid: undefined })));
        }
        return result;
    }

    function parsePrompts(json) {
        check(typeof json === 'string' && json.length <= 128000);
        const rows = JSON.parse(json);
        check(Array.isArray(rows) && rows.length <= 32);
        return rows.map(({ content, position, depth, role, scan }) => {
            check(typeof content === 'string' && content.length <= 32000 && integer(depth, 10000)
                && integer(role, 2) && [-1, 1].includes(position));
            return { content, depth, role: roles[role], inject: position === 1, scan: scan === true };
        });
    }
    function inject(messages, prompts, limit) {
        const result = [...messages];
        const ordered = prompts.filter(p => p.inject && p.content.trim()).reverse().sort((a, b) => a.depth - b.depth);
        for (const { content, role, depth } of ordered) {
            result.splice(Math.max(limit, messages.length - depth), 0, { role, content, _preventContextMerge: true });
        }
        return result;
    }
    window.RPHubTavernCompat = { surface, originalBook, parseBook, projectBook, parseLibrary, projectLibrary, parsePrompts, inject };
})();
