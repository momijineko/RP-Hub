// Lightweight, dependency-free ZIP reader/writer for RP-Hub image backups.
// Writes STORE (method = 0) entries with standard CRC32; reads STORE directly and
// DEFLATE (method = 8) via native DecompressionStream('deflate-raw').
(function (root, factory) {
    const api = factory();
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) root.RPHubImageZip = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const LIMITS = Object.freeze({
        maxFiles: 4096,
        maxFileSize: 128 * 1024 * 1024, // 128 MiB per uncompressed file
        maxTotalSize: 256 * 1024 * 1024 // 256 MiB total uncompressed bytes
    });

    const SIG_LOCAL = 0x04034b50;
    const SIG_CENTRAL = 0x02014b50;
    const SIG_EOCD = 0x06054b50;

    const CRC_TABLE = (() => {
        const table = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
            table[n] = c >>> 0;
        }
        return table;
    })();

    const crc32 = (input) => {
        const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
        let c = 0xffffffff;
        for (let i = 0; i < bytes.length; i++) {
            c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
        }
        return (c ^ 0xffffffff) >>> 0;
    };

    const assertSafePath = (name) => {
        if (typeof name !== 'string' || !name || name.length > 1024 || name.includes('\0')) {
            throw new Error('ZIP 包含无效的文件路径');
        }
        if (name.includes('\\')) {
            throw new Error(`ZIP 包含不规范路径分隔符：${name}`);
        }
        const normalized = name;
        if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
            throw new Error(`ZIP 包含绝对路径或不安全路径：${name}`);
        }
        const parts = normalized.split('/');
        // Only the final segment may be empty (directory entry trailing slash); reject '.' aliases too.
        for (let i = 0; i < parts.length; i++) {
            const seg = parts[i];
            if (seg === '..') throw new Error(`ZIP 包含目录穿越路径：${name}`);
            if (seg === '.') throw new Error(`ZIP 包含不规范路径别名：${name}`);
            if (!seg && i !== parts.length - 1) throw new Error(`ZIP 包含不规范路径：${name}`);
        }
        return normalized;
    };

    const knownInputSize = (value) => {
        if (value instanceof ArrayBuffer) return value.byteLength;
        if (ArrayBuffer.isView(value)) return value.byteLength;
        if (typeof Blob !== 'undefined' && value instanceof Blob) return value.size;
        if (value && typeof value.byteLength === 'number') return value.byteLength;
        if (value && typeof value.size === 'number') return value.size;
        return null;
    };

    const toUint8Array = async (value, maxBytes = Infinity) => {
        const declaredSize = knownInputSize(value);
        if (declaredSize !== null && declaredSize > maxBytes) {
            throw new Error(`ZIP 输入体积超出安全上限（${declaredSize} > ${maxBytes}）`);
        }
        let out;
        if (value instanceof Uint8Array) out = value;
        else if (value instanceof ArrayBuffer) out = new Uint8Array(value);
        else if (ArrayBuffer.isView(value)) out = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        else if (value && typeof value.arrayBuffer === 'function') out = new Uint8Array(await value.arrayBuffer());
        else if (typeof value === 'string') out = new TextEncoder().encode(value);
        else throw new Error('ZIP 文件内容类型不受支持');
        if (out.byteLength > maxBytes) throw new Error(`ZIP 输入体积超出安全上限（${out.byteLength} > ${maxBytes}）`);
        return out;
    };

    const dosDateTime = (dateInput) => {
        const date = dateInput ? new Date(dateInput) : new Date(Date.UTC(2024, 0, 1));
        const time = date.getTime();
        const d = Number.isFinite(time) ? date : new Date(Date.UTC(2024, 0, 1));
        const year = Math.min(2107, Math.max(1980, d.getFullYear()));
        return {
            time: ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() >> 1) & 31),
            date: (((year - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31)
        };
    };

    const buildZipParts = async (entries, options = {}) => {
        if (!Array.isArray(entries)) throw new Error('createZip 需要文件条目数组');
        const maxFiles = Number.isFinite(options.maxFiles) ? options.maxFiles : 65535;
        const maxFileSize = Number.isFinite(options.maxFileSize) ? options.maxFileSize : Infinity;
        const maxTotalSize = Number.isFinite(options.maxTotalSize) ? options.maxTotalSize : Infinity;
        if (entries.length > maxFiles || entries.length > 65535) throw new Error('ZIP 文件数量超出上限');
        let totalBytes = 0;
        const prepared = [];
        const seen = new Set();
        const utf8Flag = 0x0800;
        const encoder = new TextEncoder();
        for (const item of entries) {
            const rawName = item?.name ?? item?.path;
            const name = assertSafePath(String(rawName || ''));
            if (name.endsWith('/')) continue;
            if (seen.has(name)) throw new Error(`ZIP 内存在重复文件名：${name}`);
            seen.add(name);
            const rawData = item.data !== undefined ? item.data
                : item.content !== undefined ? item.content
                    : item.bytes !== undefined ? item.bytes : item.blob;
            const data = await toUint8Array(rawData, maxFileSize);
            totalBytes += data.byteLength;
            if (totalBytes > maxTotalSize) throw new Error('ZIP 总写入体积超出安全上限');
            prepared.push({ name, nameBytes: encoder.encode(name), data, crc: crc32(data), ...dosDateTime(item.mtime || item.date) });
        }
        const parts = [];
        let offset = 0;
        let centralTotal = 0;
        for (const entry of prepared) {
            entry.localOffset = offset;
            const header = new Uint8Array(30);
            const view = new DataView(header.buffer);
            view.setUint32(0, SIG_LOCAL, true);
            view.setUint16(4, 20, true); // version needed
            view.setUint16(6, utf8Flag, true);
            view.setUint16(8, 0, true); // STORE
            view.setUint16(10, entry.time, true);
            view.setUint16(12, entry.date, true);
            view.setUint32(14, entry.crc, true);
            view.setUint32(18, entry.data.byteLength, true);
            view.setUint32(22, entry.data.byteLength, true);
            view.setUint16(26, entry.nameBytes.length, true);
            view.setUint16(28, 0, true);
            parts.push(header, entry.nameBytes, entry.data);
            offset += 30 + entry.nameBytes.length + entry.data.byteLength;
            centralTotal += 46 + entry.nameBytes.length;
        }
        const centralStart = offset;
        const centralBuf = new Uint8Array(centralTotal + 22);
        const cView = new DataView(centralBuf.buffer);
        let cOffset = 0;
        for (const entry of prepared) {
            cView.setUint32(cOffset, SIG_CENTRAL, true);
            cView.setUint16(cOffset + 4, 20, true); // version made by
            cView.setUint16(cOffset + 6, 20, true); // version needed
            cView.setUint16(cOffset + 8, utf8Flag, true);
            cView.setUint16(cOffset + 10, 0, true); // STORE
            cView.setUint16(cOffset + 12, entry.time, true);
            cView.setUint16(cOffset + 14, entry.date, true);
            cView.setUint32(cOffset + 16, entry.crc, true);
            cView.setUint32(cOffset + 20, entry.data.byteLength, true);
            cView.setUint32(cOffset + 24, entry.data.byteLength, true);
            cView.setUint16(cOffset + 28, entry.nameBytes.length, true);
            cView.setUint32(cOffset + 42, entry.localOffset, true);
            centralBuf.set(entry.nameBytes, cOffset + 46);
            cOffset += 46 + entry.nameBytes.length;
        }
        cView.setUint32(cOffset, SIG_EOCD, true);
        cView.setUint16(cOffset + 4, 0, true);
        cView.setUint16(cOffset + 6, 0, true);
        cView.setUint16(cOffset + 8, prepared.length, true);
        cView.setUint16(cOffset + 10, prepared.length, true);
        cView.setUint32(cOffset + 12, centralTotal, true);
        cView.setUint32(cOffset + 16, centralStart, true);
        cView.setUint16(cOffset + 20, 0, true);
        parts.push(centralBuf);
        return { parts, size: offset + centralBuf.byteLength };
    };

    const createZipBlob = async (entries, options = {}) => {
        const { parts } = await buildZipParts(entries, options);
        return new Blob(parts, { type: 'application/zip' });
    };

    const createZip = async (entries, options = {}) => {
        const { parts, size } = await buildZipParts(entries, options);
        const out = new Uint8Array(size);
        let pos = 0;
        for (const part of parts) {
            out.set(part, pos);
            pos += part.byteLength;
        }
        return out;
    };

    const inflateRawBounded = async (compressed, maxBytes) => {
        if (typeof DecompressionStream !== 'function') {
            throw new Error('当前环境不支持 DEFLATE（deflate-raw）解压：缺少原生 DecompressionStream');
        }
        let ds;
        try {
            ds = new DecompressionStream('deflate-raw');
        } catch (_) {
            throw new Error('当前浏览器不支持 DecompressionStream("deflate-raw")，请使用最新版浏览器打开备份');
        }
        const limit = Number.isFinite(maxBytes) ? Math.max(0, maxBytes) : 0;
        const writer = ds.writable.getWriter();
        const writePromise = (async () => {
            await writer.write(compressed);
            await writer.close();
        })().catch(() => { });
        const reader = ds.readable.getReader();
        const chunks = [];
        let total = 0;
        try {
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                if (value?.byteLength) {
                    total += value.byteLength;
                    if (total > limit) throw new Error('ZIP 解压体积超出安全上限（超出条目声明大小或疑似 ZIP 炸弹）');
                    chunks.push(value);
                }
            }
            await writePromise;
        } catch (error) {
            try { await reader.cancel(); } catch (_) { }
            throw error;
        } finally {
            try { reader.releaseLock(); } catch (_) { }
            try { writer.releaseLock(); } catch (_) { }
        }
        if (total !== limit && total > limit) throw new Error('ZIP 解压体积超出安全上限');
        const out = new Uint8Array(total);
        let pos = 0;
        for (const chunk of chunks) {
            out.set(chunk, pos);
            pos += chunk.byteLength;
        }
        return out;
    };

    const hasZip64Extra = (bytes, start, extraLen) => {
        let pos = start;
        const end = start + extraLen;
        while (pos + 4 <= end) {
            const view = new DataView(bytes.buffer, bytes.byteOffset + pos, 4);
            const tag = view.getUint16(0, true);
            const size = view.getUint16(2, true);
            if (tag === 0x0001) return true;
            pos += 4 + size;
        }
        return false;
    };

    const sameBytes = (a, b) => {
        if (a.byteLength !== b.byteLength) return false;
        for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
        return true;
    };

    const findEocd = (bytes, view) => {
        const minPos = Math.max(0, bytes.byteLength - 22 - 65535);
        for (let pos = bytes.byteLength - 22; pos >= minPos; pos--) {
            if (view.getUint32(pos, true) === SIG_EOCD) {
                const commentLen = view.getUint16(pos + 20, true);
                if (pos + 22 + commentLen === bytes.byteLength) return pos;
            }
        }
        return -1;
    };

    const readZip = async (input, options = {}) => {
        const maxFiles = Number.isFinite(options.maxFiles) ? options.maxFiles : LIMITS.maxFiles;
        const maxFileSize = Number.isFinite(options.maxFileSize) ? options.maxFileSize : LIMITS.maxFileSize;
        const maxTotalSize = Number.isFinite(options.maxTotalSize) ? options.maxTotalSize : LIMITS.maxTotalSize;
        const maxInputSize = Number.isFinite(options.maxInputSize) ? options.maxInputSize : maxTotalSize + 64 * 1024 * 1024;
        const bytes = await toUint8Array(input, maxInputSize);
        if (bytes.byteLength < 22) throw new Error('ZIP 文件过小或已损坏');
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const verifyCrc = options.verifyCrc !== false;

        const eocdPos = findEocd(bytes, view);
        if (eocdPos === -1) throw new Error('不是有效的 ZIP 文件（缺少中央目录结尾记录）');
        const diskNum = view.getUint16(eocdPos + 4, true);
        const cdDisk = view.getUint16(eocdPos + 6, true);
        const diskEntries = view.getUint16(eocdPos + 8, true);
        const totalEntries = view.getUint16(eocdPos + 10, true);
        const cdSize = view.getUint32(eocdPos + 12, true);
        const cdOffset = view.getUint32(eocdPos + 16, true);
        if (diskNum !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) {
            throw new Error('不支持跨分卷 ZIP 文件');
        }
        if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
            throw new Error('不支持 ZIP64 格式');
        }
        if (totalEntries > maxFiles) throw new Error(`ZIP 文件数量超出上限（${maxFiles}）`);
        if (cdOffset + cdSize > eocdPos) throw new Error('ZIP 中央目录偏移无效');

        const results = [];
        const seen = new Set();
        let pos = cdOffset;
        let declaredTotal = 0;
        let actualTotal = 0;
        for (let i = 0; i < totalEntries; i++) {
            if (pos + 46 > eocdPos || view.getUint32(pos, true) !== SIG_CENTRAL) {
                throw new Error('ZIP 中央目录记录损坏');
            }
            const flags = view.getUint16(pos + 8, true);
            const method = view.getUint16(pos + 10, true);
            const crc = view.getUint32(pos + 16, true);
            const compSize = view.getUint32(pos + 20, true);
            const uncompSize = view.getUint32(pos + 24, true);
            const nameLen = view.getUint16(pos + 28, true);
            const extraLen = view.getUint16(pos + 30, true);
            const commentLen = view.getUint16(pos + 32, true);
            const localOffset = view.getUint32(pos + 42, true);
            const diskStart = view.getUint16(pos + 34, true);
            const end = pos + 46 + nameLen + extraLen + commentLen;
            if (end > eocdPos) throw new Error('ZIP 中央目录记录越界');

            if (uncompSize === 0xffffffff || compSize === 0xffffffff || localOffset === 0xffffffff
                || diskStart === 0xffff || diskStart !== 0 || hasZip64Extra(bytes, pos + 46 + nameLen, extraLen)) {
                throw new Error('不支持 ZIP64 格式或 ZIP64 扩展字段');
            }
            if ((flags & 0x0041) || (flags & 0x2000)) throw new Error('不支持加密的 ZIP 文件');
            if (flags & 0x0008) throw new Error('不支持带数据描述符（未知本地大小）的 ZIP 条目');
            if (method !== 0 && method !== 8) throw new Error(`不支持的 ZIP 压缩方式：${method}`);
            if (uncompSize > maxFileSize) throw new Error(`ZIP 单文件大小超出上限：${uncompSize}`);
            declaredTotal += uncompSize;
            if (declaredTotal > maxTotalSize) throw new Error('ZIP 总解压体积超出安全上限');

            const centralNameBytes = bytes.subarray(pos + 46, pos + 46 + nameLen);
            const rawName = new TextDecoder('utf-8').decode(centralNameBytes);
            const name = assertSafePath(rawName);
            pos = end;

            const isDir = name.endsWith('/');
            if (isDir) {
                if (uncompSize !== 0) throw new Error(`ZIP 目录条目大小非零：${name}`);
                continue;
            }
            if (seen.has(name)) throw new Error(`ZIP 内存在重复文件路径：${name}`);
            seen.add(name);

            if (localOffset + 30 > cdOffset || view.getUint32(localOffset, true) !== SIG_LOCAL) {
                throw new Error(`ZIP 本地文件头损坏：${name}`);
            }
            const localFlags = view.getUint16(localOffset + 6, true);
            const localMethod = view.getUint16(localOffset + 8, true);
            const localCrc = view.getUint32(localOffset + 14, true);
            const localCompSize = view.getUint32(localOffset + 18, true);
            const localUncompSize = view.getUint32(localOffset + 22, true);
            const localNameLen = view.getUint16(localOffset + 26, true);
            const localExtraLen = view.getUint16(localOffset + 28, true);
            const localNameStart = localOffset + 30;
            const dataStart = localNameStart + localNameLen + localExtraLen;
            if (dataStart > cdOffset || dataStart > bytes.byteLength || hasZip64Extra(bytes, localNameStart + localNameLen, localExtraLen)) {
                throw new Error(`ZIP 本地文件头扩展越界或包含 ZIP64 字段：${name}`);
            }
            if ((localFlags & 0x0041) || localFlags !== flags || localMethod !== method
                || localCrc !== crc || localCompSize !== compSize || localUncompSize !== uncompSize
                || !sameBytes(centralNameBytes, bytes.subarray(localNameStart, localNameStart + localNameLen))) {
                throw new Error(`ZIP 本地文件头与中央目录字段不一致：${name}`);
            }
            if (dataStart + compSize > cdOffset || dataStart + compSize > bytes.byteLength) {
                throw new Error(`ZIP 数据块越界：${name}`);
            }
            const compressed = bytes.subarray(dataStart, dataStart + compSize);
            let data;
            if (method === 0) {
                if (compSize !== uncompSize) throw new Error(`ZIP STORE 条目大小不一致：${name}`);
                // Zero-copy view into the input buffer; entries are released promptly by callers.
                data = compressed;
            } else {
                // Bound stream by both declared per-entry size and remaining total budget.
                data = await inflateRawBounded(compressed, Math.min(maxFileSize, uncompSize, maxTotalSize - actualTotal));
            }
            if (data.byteLength !== uncompSize) throw new Error(`ZIP 解压后大小与清单不符：${name}`);
            actualTotal += data.byteLength;
            if (actualTotal > maxTotalSize) throw new Error('ZIP 总解压体积超出安全上限');
            if (verifyCrc && crc32(data) !== crc) throw new Error(`ZIP CRC32 校验失败：${name}`);

            results.push({
                name,
                method,
                compressedSize: compSize,
                size: data.byteLength,
                crc32: crc,
                data,
                text() { return new TextDecoder('utf-8').decode(data); },
                blob(type = 'application/octet-stream') { return new Blob([data], { type }); }
            });
            if (results.length > maxFiles) throw new Error(`ZIP 文件数量超出上限（${maxFiles}）`);
        }
        return results;
    };

    return {
        LIMITS,
        crc32,
        assertSafePath,
        createZip,
        createZipBlob,
        writeZip: createZip,
        readZip,
        parseZip: readZip
    };
});
