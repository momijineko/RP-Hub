/*
 * GPT Responses API 图像生成支持（可选模式）
 *
 * 部分中转站支持 /v1/responses + image_generation 工具。与 /images/generations 不同，
 * 它可以把稳定设定放进 system 级的 instructions，把当前画面放进 input，并通过 SSE
 * 返回生成进度与最终图片。这里只负责请求与解析；模型/参数由各生图驱动拼装。
 *
 * 挂载到 window.RPHubGptResponses，并兼容 CommonJS 以便测试。
 */
(function (root) {
    'use strict';

    const DEFAULT_INSTRUCTIONS = [
        '你是专业摄影师，正在为一个虚构创作项目拍摄写实摄影作品。',
        '请根据用户给出的画面描述生成图片，准确呈现人物、服装、姿势、构图、镜头与光线。',
        '所有人物均为成年人，不得生成未成年人或暗示未成年的内容。',
        '只生成图片，不要输出文字说明。'
    ].join('\n');
    const FALLBACK_HTTP_STATUS = new Set([404, 405, 501]);
    const VALID_QUALITY = new Set(['auto', 'high', 'medium', 'low']);
    const VALID_MODERATION = new Set(['auto', 'low']);
    const VALID_OUTPUT_FORMAT = new Set(['png', 'jpeg', 'webp']);
    const VALID_BACKGROUND = new Set(['transparent', 'opaque', 'auto']);

    const createError = (message, extra = {}) => {
        const error = new Error(message);
        Object.assign(error, extra);
        return error;
    };

    const isPolicyMessage = (text) => /(?:content[_\s-]?policy|moderation|safety|refus|violat|policy|flag|prohibit|restrict|block|reject|inappropriate|审核|违规|敏感|拒绝|不适当)/i.test(String(text || ''));

    const isUnsupportedMessage = (text) => {
        const value = String(text || '');
        if (isPolicyMessage(value)) return false;
        return /(?:not\s+supported|unsupported|unknown|invalid|no\s+such|not\s+found|image_generation|responses|tool|工具|不支持|未实现|无此)/i.test(value);
    };

    const getHeader = (headers, name) => {
        if (!headers) return '';
        if (typeof headers.get === 'function') return String(headers.get(name) || '');
        return String(headers[name] ?? headers[name.toLowerCase()] ?? '');
    };

    const buildImageTool = (options = {}) => {
        const tool = { type: 'image_generation' };
        const model = String(options.model || '').trim();
        if (model) tool.model = model;
        const size = String(options.size || '').trim();
        if (size) tool.size = size;
        const quality = String(options.quality || '').trim().toLowerCase();
        if (VALID_QUALITY.has(quality)) tool.quality = quality;
        const moderation = String(options.moderation || '').trim().toLowerCase();
        if (VALID_MODERATION.has(moderation)) tool.moderation = moderation;
        const outputFormat = String(options.outputFormat || options.output_format || '').trim().toLowerCase();
        if (VALID_OUTPUT_FORMAT.has(outputFormat)) tool.output_format = outputFormat;
        const compressionRaw = options.outputCompression ?? options.output_compression;
        if (compressionRaw !== undefined && compressionRaw !== null && String(compressionRaw).trim() !== '') {
            const compression = Number(compressionRaw);
            if (Number.isFinite(compression) && compression >= 0 && compression <= 100) {
                tool.output_compression = Math.round(compression);
            }
        }
        const background = String(options.background || '').trim().toLowerCase();
        if (VALID_BACKGROUND.has(background)) tool.background = background;
        const n = Number(options.n);
        if (Number.isInteger(n) && n >= 1 && n <= 4) tool.n = n;
        return tool;
    };

    const itemToImage = (item) => {
        if (!item || typeof item !== 'object') return null;
        const b64 = typeof item.result === 'string' ? item.result
            : (typeof item.b64_json === 'string' ? item.b64_json : '');
        if (b64) {
            return {
                b64_json: b64,
                revisedPrompt: item.revised_prompt || item.revisedPrompt || ''
            };
        }
        if (typeof item.url === 'string' && item.url && [undefined, 'image', 'image_generation_call'].includes(item.type)) {
            return {
                url: item.url,
                revisedPrompt: item.revised_prompt || item.revisedPrompt || ''
            };
        }
        return null;
    };

    const extractImageItemFromPayload = (payload) => {
        const walk = (node, depth = 0) => {
            if (!node || typeof node !== 'object' || depth > 4) return null;
            if (Array.isArray(node)) {
                for (const entry of node) {
                    const found = walk(entry, depth + 1);
                    if (found) return found;
                }
                return null;
            }
            const direct = itemToImage(node);
            if (direct) return direct;
            for (const key of ['output', 'output_item', 'item', 'response', 'data']) {
                if (node[key] === undefined) continue;
                const found = walk(node[key], depth + 1);
                if (found) return found;
            }
            return null;
        };
        return walk(payload);
    };

    const progressForEvent = (type, payload) => {
        if (type === 'response.created') return 5;
        if (type === 'response.in_progress') return 10;
        if (type === 'response.image_generation_call.in_progress') return 20;
        if (type === 'response.image_generation_call.generating') return 30;
        if (type === 'response.image_generation_call.partial_image') {
            const index = Number(payload?.partial_image_index ?? payload?.partial_index ?? 0);
            return Math.min(80, 45 + (Number.isFinite(index) ? Math.max(0, index) : 0) * 8);
        }
        if (type === 'response.output_item.done') return 85;
        if (type === 'response.completed') return 95;
        return null;
    };

    const createSseProcessor = (onProgress) => {
        let item = null;
        let failedMessage = '';
        let streamError = '';
        let sawImageActivity = false;
        const emit = (value) => {
            if (typeof onProgress !== 'function') return;
            try { onProgress(value); } catch (_) { /* ignore */ }
        };
        const handleBlock = (block) => {
            const dataLines = [];
            for (const line of String(block || '').split(/\r?\n/)) {
                if (!line.startsWith('data:')) continue;
                dataLines.push(line.slice(5).trimStart());
            }
            if (!dataLines.length) return;
            const data = dataLines.join('\n').trim();
            if (!data || data === '[DONE]') return;
            let payload;
            try { payload = JSON.parse(data); } catch (_) { return; }
            if (!payload || typeof payload !== 'object') return;
            const type = String(payload.type || '');
            const responseObj = payload.response && typeof payload.response === 'object' ? payload.response : null;
            if (type === 'response.failed') {
                failedMessage = responseObj?.error?.message
                    || payload?.error?.message
                    || payload?.message
                    || 'Responses 请求失败';
                return;
            }
            if (type === 'error') {
                streamError = streamError || payload?.error?.message || payload?.message || 'Responses 流返回错误';
                return;
            }
            if (type.startsWith('response.image_generation_call.')) sawImageActivity = true;
            const candidate = extractImageItemFromPayload(payload);
            if (candidate) {
                item = candidate;
                sawImageActivity = true;
            }
            const percent = progressForEvent(type, payload);
            if (percent !== null && !item) emit(percent);
        };
        return {
            handleBlock,
            getState: () => ({ item, failedMessage, streamError, sawImageActivity })
        };
    };

    const buildSseError = (state) => {
        if (state.item) return null;
        if (state.failedMessage) {
            return createError(state.failedMessage, {
                detail: state.failedMessage,
                code: 'responses_failed',
                fallbackSafe: !state.sawImageActivity && !isPolicyMessage(state.failedMessage)
            });
        }
        if (state.streamError) {
            return createError(state.streamError, {
                detail: state.streamError,
                code: 'responses_error',
                fallbackSafe: !state.sawImageActivity && !isPolicyMessage(state.streamError)
            });
        }
        return createError('Responses API 未返回图片结果', {
            detail: 'Responses API 未返回图片结果',
            code: 'responses_empty',
            fallbackSafe: !state.sawImageActivity
        });
    };

    const consumeSse = async (response, { onProgress, signal } = {}) => {
        const processor = createSseProcessor(onProgress);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        try {
            while (true) {
                if (signal?.aborted) throw createError('已取消', { aborted: true, code: 'ABORTED' });
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                let match;
                while ((match = /\r?\n\r?\n/.exec(buffer))) {
                    processor.handleBlock(buffer.slice(0, match.index));
                    buffer = buffer.slice(match.index + match[0].length);
                }
            }
            buffer += decoder.decode();
            if (buffer.trim()) processor.handleBlock(buffer);
        } catch (error) {
            if (error?.aborted || signal?.aborted || error?.name === 'AbortError') throw error;
            const state = processor.getState();
            const message = `响应流读取失败: ${error?.message || error}`;
            const stateError = buildSseError(state);
            if (stateError) {
                stateError.detail = stateError.detail || message;
                stateError.code = stateError.code || 'stream_error';
                stateError.fallbackSafe = !state.sawImageActivity && !isPolicyMessage(message);
                throw stateError;
            }
            throw createError(message, { detail: message, code: 'stream_error', fallbackSafe: false });
        }
        const state = processor.getState();
        if (state.item) return state.item;
        const error = buildSseError(state);
        if (error) throw error;
        return null;
    };

    const parseTextBody = (text, onProgress) => {
        const trimmed = String(text || '').trim();
        if (!trimmed) return null;
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            try {
                const payload = JSON.parse(trimmed);
                return extractImageItemFromPayload(payload);
            } catch (_) { /* 继续按 SSE 文本解析 */ }
        }
        const processor = createSseProcessor(onProgress);
        for (const block of trimmed.split(/\r?\n\r?\n/)) processor.handleBlock(block);
        const state = processor.getState();
        if (state.item) return state.item;
        const error = buildSseError(state);
        if (error) throw error;
        return null;
    };

    /**
     * 发送 Responses API 图像生成请求并返回 { b64_json } 或 { url }。
     * 失败时抛出带 status / detail / fallbackSafe / aborted 标记的错误。
     */
    const requestImage = async ({ fetchImpl, url, headers, body, signal, onProgress } = {}) => {
        if (typeof fetchImpl !== 'function') {
            throw createError('当前环境不支持 fetch', { code: 'config_error' });
        }
        let response;
        try {
            response = await fetchImpl(url, {
                method: 'POST',
                headers,
                body: JSON.stringify(body),
                signal
            });
        } catch (error) {
            if (signal?.aborted || error?.name === 'AbortError') {
                throw createError('已取消', { aborted: true, code: 'ABORTED' });
            }
            const message = `网络请求异常: ${error?.message || error}`;
            throw createError(message, { detail: message, code: 'network_error', fallbackSafe: true });
        }
        const status = Number(response?.status || 0);
        if (response?.ok === false || status >= 400) {
            let raw = '';
            try {
                raw = typeof response.text === 'function' ? await response.text() : '';
            } catch (_) { /* ignore */ }
            let detail = raw;
            try {
                const json = JSON.parse(raw);
                detail = json?.error?.message || (typeof json?.error === 'string' ? json.error : '') || json?.message || raw;
            } catch (_) { /* ignore */ }
            const fallbackSafe = FALLBACK_HTTP_STATUS.has(status)
                || (status === 400 && isUnsupportedMessage(detail));
            throw createError(detail || `Responses API HTTP ${status}`, {
                status,
                detail,
                code: 'http_error',
                fallbackSafe
            });
        }

        const contentType = getHeader(response?.headers, 'content-type');
        if (/application\/json/i.test(contentType)) {
            let payload;
            try { payload = await response.json(); } catch (error) {
                const message = `Responses 响应解析失败: ${error?.message || error}`;
                throw createError(message, { detail: message, code: 'parse_error' });
            }
            const item = extractImageItemFromPayload(payload);
            if (item) return item;
            throw createError('Responses API 未返回图片结果', {
                detail: 'Responses API 未返回图片结果',
                code: 'responses_empty',
                fallbackSafe: true
            });
        }
        if (response?.body && typeof response.body.getReader === 'function') {
            return consumeSse(response, { onProgress, signal });
        }
        const text = typeof response?.text === 'function' ? await response.text() : '';
        const item = parseTextBody(text, onProgress);
        if (item) return item;
        throw createError('Responses API 未返回图片结果', {
            detail: 'Responses API 未返回图片结果',
            code: 'responses_empty',
            fallbackSafe: true
        });
    };

    const api = Object.freeze({
        DEFAULT_INSTRUCTIONS,
        buildImageTool,
        extractImageItemFromPayload,
        requestImage,
        isPolicyMessage,
        isUnsupportedMessage
    });

    if (root) root.RPHubGptResponses = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
