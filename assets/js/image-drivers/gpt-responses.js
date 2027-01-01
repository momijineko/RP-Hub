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
        return /(?:image_generation.{0,60}(?:not supported|unsupported|unavailable|不支持|未实现)|(?:unsupported|unknown tool(?: type)?|does not support|不支持).{0,60}image_generation)/i.test(value);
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
        return tool;
    };

    const itemToImage = (item) => {
        if (!item || typeof item !== 'object') return null;
        const b64 = typeof item.result === 'string' ? item.result
            : (typeof item.b64_json === 'string' ? item.b64_json : '');
        if (b64 && [undefined, 'image', 'image_generation_call'].includes(item.type)) {
            return {
                b64_json: b64,
                revisedPrompt: item.revised_prompt || item.revisedPrompt || ''
            };
        }
        if (typeof item.url === 'string' && /^https?:\/\//i.test(item.url.trim()) && [undefined, 'image', 'image_generation_call'].includes(item.type)) {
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

    const responseFailure = (payload) => {
        const messages = Array.isArray(payload?.output) ? payload.output : [];
        for (const item of messages) {
            const refusal = Array.isArray(item?.content) && item.content.find(part => part?.type === 'refusal');
            if (refusal) return refusal.refusal || 'Responses 拒绝生成图片';
        }
        return payload?.error?.message
            || (typeof payload?.error === 'string' ? payload.error : '')
            || (payload?.status === 'incomplete' ? payload.incomplete_details?.reason || 'Responses 未完成' : '')
            || (payload?.status === 'failed' ? 'Responses 请求失败' : '');
    };

    const readImage = (payload) => {
        const failure = responseFailure(payload);
        if (failure) throw createError(String(failure), { code: 'responses_failed' });
        const item = extractImageItemFromPayload(payload);
        if (item) return item;
        throw createError('Responses API 未返回图片结果', { code: 'responses_empty' });
    };

    const createSseProcessor = (onProgress) => {
        let item = null;
        const handleBlock = (block) => {
            const data = block.split(/\r?\n/)
                .filter(line => line.startsWith('data:'))
                .map(line => line.slice(5).trimStart())
                .join('\n').trim();
            if (!data) return false;
            if (data === '[DONE]') return true;
            let payload;
            try { payload = JSON.parse(data); } catch (_) { return false; }
            const type = payload?.type;
            switch (type) {
                case 'response.failed':
                case 'response.incomplete':
                case 'error':
                    throw createError(String(responseFailure(payload.response)
                        || responseFailure(payload) || payload.message || 'Responses 请求未完成'), {
                        code: 'responses_failed'
                    });
                case 'response.completed': {
                    const failure = responseFailure(payload.response);
                    if (failure) throw createError(String(failure), { code: 'responses_failed' });
                    item = extractImageItemFromPayload(payload) || item;
                    return true;
                }
                case 'response.output_item.done': {
                    const failure = responseFailure({ output: [payload.item] });
                    if (failure) throw createError(String(failure), { code: 'responses_failed' });
                    item = extractImageItemFromPayload(payload) || item;
                    break;
                }
            }
            const percent = progressForEvent(type, payload);
            if (percent !== null && !item && typeof onProgress === 'function') {
                try { onProgress(percent); } catch (_) { /* ignore */ }
            }
            return false;
        };
        const finish = () => item || readImage(null);
        return { handleBlock, finish };
    };

    const consumeSse = async (response, { onProgress, signal } = {}) => {
        const processor = createSseProcessor(onProgress);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        const cancel = () => { void reader.cancel().catch(() => {}); };
        signal?.addEventListener('abort', cancel, { once: true });
        try {
            while (true) {
                signal?.throwIfAborted();
                const { done, value } = await reader.read();
                signal?.throwIfAborted();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                let match;
                while ((match = /\r?\n\r?\n/.exec(buffer))) {
                    const terminal = processor.handleBlock(buffer.slice(0, match.index));
                    if (terminal) return processor.finish();
                    buffer = buffer.slice(match.index + match[0].length);
                }
            }
            buffer += decoder.decode();
            if (buffer.trim()) processor.handleBlock(buffer);
            return processor.finish();
        } finally {
            signal?.removeEventListener('abort', cancel);
            cancel();
            reader.releaseLock();
        }
    };

    const parseTextBody = (text, onProgress) => {
        const trimmed = String(text || '').trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            return readImage(JSON.parse(trimmed));
        }
        const processor = createSseProcessor(onProgress);
        for (const block of trimmed.split(/\r?\n\r?\n/)) {
            if (processor.handleBlock(block)) break;
        }
        return processor.finish();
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
            throw createError(message, { detail: message, code: 'network_error' });
        }
        const status = Number(response?.status || 0);
        if (response?.ok === false || status >= 400) {
            let raw = '';
            try {
                raw = typeof response.text === 'function' ? await response.text() : '';
            } catch (_) { /* ignore */ }
            signal?.throwIfAborted();
            let detail = raw;
            let errorCode;
            try {
                const json = JSON.parse(raw);
                errorCode = json?.error?.code;
                detail = json?.error?.message || (typeof json?.error === 'string' ? json.error : '') || json?.message || raw;
            } catch (_) { /* ignore */ }
            const routeError = !errorCode && (
                status !== 404 || !detail || /^(?:404\s+)?(?:page |route |endpoint )?not found[.!]?$/i.test(String(detail).trim())
                || /(?:cannot post|route not found|unknown endpoint).{0,80}responses/i.test(String(detail))
            );
            const fallbackSafe = !isPolicyMessage(errorCode) && !isPolicyMessage(detail) && (
                (FALLBACK_HTTP_STATUS.has(status) && (routeError || errorCode === 'unsupported_endpoint'))
                || (status === 400 && isUnsupportedMessage(detail))
            );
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
            signal?.throwIfAborted();
            return readImage(payload);
        }
        if (response?.body && typeof response.body.getReader === 'function') {
            return consumeSse(response, { onProgress, signal });
        }
        const text = typeof response?.text === 'function' ? await response.text() : '';
        signal?.throwIfAborted();
        return parseTextBody(text, onProgress);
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
