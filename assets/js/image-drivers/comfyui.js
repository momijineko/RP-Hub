/*
 * ComfyUI 自定义工作流驱动（本地或远程 ComfyUI 服务）
 * - 异步任务：POST /prompt 提交，GET /history/{prompt_id} 单次查询（轮询/重试/超时/取消由 image-generation.js 统一控制）
 * - 图片下载：GET /view?filename=...&subfolder=...&type=...（同源才携带鉴权头）
 * - 工作流映射：纯 JSON 解析、结构校验、深拷贝写入，绝不执行任何脚本或表达式
 * 挂载到 window.RPHubImageDrivers['comfyui']，并兼容 CommonJS。
 */
(function (root, factory) {
    const driver = factory(root);
    const mountTarget = typeof window !== 'undefined' ? window : root;
    if (mountTarget) {
        mountTarget.RPHubImageDrivers = mountTarget.RPHubImageDrivers || {};
        mountTarget.RPHubImageDrivers['comfyui'] = driver;
    }
    if (root && root !== mountTarget) {
        root.RPHubImageDrivers = root.RPHubImageDrivers || {};
        root.RPHubImageDrivers['comfyui'] = driver;
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = driver;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';

    const DRIVER_ID = 'comfyui';
    const AUTH_TYPES = ['none', 'bearer', 'api-key', 'basic'];
    const MAX_WORKFLOW_BYTES = 2 * 1024 * 1024; // 2 MiB
    const MAX_JSON_DEPTH = 100;
    const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
    const CAPABILITIES = Object.freeze({
        asyncJobs: true,
        balance: false,
        styles: false,
        negativePrompt: true,
        modelsFetch: true,
        workflow: true,
        imageEdit: true
    });
    const MAPPING_KINDS = ['positive', 'negative', 'width', 'height', 'seed', 'model'];
    const LATENT_CLASS_TYPES = new Set(['EmptyLatentImage', 'EmptySD3LatentImage']);
    const SAMPLER_CLASS_TYPES = new Set(['KSampler', 'KSamplerAdvanced']);

    const defaultClientId = (() => {
        try {
            if (root?.crypto?.randomUUID) return `rphub-${root.crypto.randomUUID()}`;
        } catch (_) { /* fallback below */ }
        return `rphub-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    })();

    const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

    function isPlainObject(value) {
        if (!value || typeof value !== 'object') return false;
        const proto = Object.getPrototypeOf(value);
        return proto === Object.prototype || proto === null;
    }

    function getParams(source) {
        if (!isPlainObject(source)) return {};
        return isPlainObject(source.params) ? source.params : {};
    }

    function sanitizeText(input, secrets = []) {
        let text = typeof input === 'string' ? input : String(input ?? '');
        const uniqueSecrets = Array.from(new Set(
            (Array.isArray(secrets) ? secrets : [secrets])
                .filter(s => typeof s === 'string' && s.trim().length >= 3)
                .map(s => s.trim())
        )).sort((a, b) => b.length - a.length);
        for (const secret of uniqueSecrets) {
            text = text.split(secret).join('[REDACTED]');
            try {
                const encoded = encodeURIComponent(secret);
                if (encoded !== secret) text = text.split(encoded).join('[REDACTED]');
            } catch (_) { /* ignore encoding errors */ }
        }
        text = text.replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[REDACTED]@');
        text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]');
        text = text.replace(/\b(x-api-key["'\s:=]+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]');
        text = text.replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{6,}\b/g, '$1-[REDACTED]');
        text = text.replace(/([?&](?:api[_-]?key|key|token|access[_-]?token|auth|authorization|secret|password|sign|signature|credential)=)[^&\s"'<>#]*/gi, '$1[REDACTED]');
        return text.slice(0, 500);
    }

    function stripCredentialQueryParams(rawUrl) {
        try {
            const isRelative = !/^[a-z][a-z0-9+.-]*:/i.test(rawUrl);
            const parsed = new URL(rawUrl, 'http://rphub.invalid');
            for (const name of Array.from(parsed.searchParams.keys())) {
                if (/^(?:token|api_?key|api-key|key|auth|authorization|secret|password|access_?token|sign|signature|credential)$/i.test(name)) {
                    parsed.searchParams.delete(name);
                }
            }
            parsed.username = '';
            parsed.password = '';
            parsed.hash = '';
            if (isRelative) return `${parsed.pathname}${parsed.search}`;
            return parsed.href;
        } catch (_) {
            return String(rawUrl || '').replace(/[?&](?:token|api_?key|key|auth|secret)=([^&#]*)/gi, '$1');
        }
    }

    function normalizeBaseUrl(rawBaseUrl) {
        const raw = String(rawBaseUrl ?? '').trim();
        if (!raw) throw new Error('未配置有效 Base URL（ComfyUI 服务地址不能为空）');
        let parsed;
        try {
            parsed = new URL(raw);
        } catch (_) {
            throw new Error(`无效的 Base URL: ${sanitizeText(raw)}`);
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('Base URL 仅支持 http/https 协议');
        }
        if (parsed.username || parsed.password) {
            throw new Error('Base URL 不允许内嵌用户名或密码');
        }
        parsed.search = '';
        parsed.hash = '';
        parsed.pathname = parsed.pathname.replace(/\/+$/, '');
        return stripTrailingSlashes(parsed.href);
    }

    function stripTrailingSlashes(value) {
        return String(value || '').replace(/\/+$/, '');
    }

    function getRawBaseUrlCandidate(...sources) {
        for (const source of sources) {
            if (!isPlainObject(source)) continue;
            if (source.baseUrl !== undefined && source.baseUrl !== null) return source.baseUrl;
            if (source.apiUrl !== undefined && source.apiUrl !== null) return source.apiUrl;
        }
        const params = {};
        for (const source of sources) Object.assign(params, getParams(source));
        if (params.baseUrl !== undefined && params.baseUrl !== null) return params.baseUrl;
        return undefined;
    }

    function resolveBaseUrl(...sources) {
        return normalizeBaseUrl(getRawBaseUrlCandidate(...sources));
    }

    function getEndpointOverride(sources) {
        const params = {};
        for (const source of sources) Object.assign(params, getParams(source));
        for (const candidate of [params.endpointOverride, ...sources.map(s => s?.endpointOverride)]) {
            if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
        }
        return '';
    }

    function normalizeEndpoint(sources = {}) {
        const list = Array.isArray(sources) ? sources : [sources];
        const baseUrl = resolveBaseUrl(...list);
        let promptUrl = `${baseUrl}/prompt`;
        const override = getEndpointOverride(list);
        if (override) {
            const cleanOverride = stripCredentialQueryParams(override);
            let resolved;
            try {
                resolved = new URL(cleanOverride, `${baseUrl}/`).href;
            } catch (_) {
                throw new Error(`无效的 endpointOverride: ${sanitizeText(override)}`);
            }
            if (new URL(resolved).origin !== new URL(baseUrl).origin) {
                throw new Error('endpointOverride 与 Base URL 不同源，已拒绝跨源请求以保护凭据');
            }
            promptUrl = resolved;
        }
        return {
            baseUrl,
            promptUrl,
            endpoint: promptUrl,
            historyUrl: id => `${baseUrl}/history/${encodeURIComponent(String(id || ''))}`,
            viewUrl: params => buildViewUrl(baseUrl, params),
            systemStatsUrl: `${baseUrl}/system_stats`,
            objectInfoUrl: `${baseUrl}/object_info/CheckpointLoaderSimple`
        };
    }

    function buildViewUrl(baseUrl, image = {}) {
        const filename = String(image.filename ?? '').trim();
        if (!filename) throw new Error('缺少图片文件名 (filename)');
        const subfolder = String(image.subfolder ?? '');
        const type = String(image.type ?? 'output') || 'output';
        return `${baseUrl}/view?filename=${encodeURIComponent(filename)}&subfolder=${encodeURIComponent(subfolder)}&type=${encodeURIComponent(type)}`;
    }

    function getAuthType(config = {}, params = {}) {
        const raw = String(config?.authType || params?.authType || 'none').toLowerCase();
        return AUTH_TYPES.includes(raw) ? raw : 'none';
    }

    function getApiKey(...sources) {
        for (const source of sources) {
            if (!isPlainObject(source)) continue;
            for (const field of ['key', 'apiKey', 'token']) {
                if (typeof source[field] === 'string' && source[field].trim()) return source[field].trim();
            }
        }
        for (const source of sources) {
            const params = getParams(source);
            for (const field of ['apiKey', 'key', 'token']) {
                if (typeof params[field] === 'string' && params[field].trim()) return params[field].trim();
            }
        }
        return '';
    }

    function toBase64(text) {
        if (typeof Buffer !== 'undefined') return Buffer.from(text, 'utf8').toString('base64');
        return btoa(unescape(encodeURIComponent(text)));
    }

    function buildAuthHeaders(authType, apiKey) {
        if (!apiKey || authType === 'none') return {};
        if (authType === 'api-key') return { 'X-API-Key': apiKey };
        if (authType === 'basic') {
            const token = apiKey.startsWith('Basic ')
                ? apiKey.slice(6).trim()
                : toBase64(apiKey);
            return { Authorization: `Basic ${token}` };
        }
        return { Authorization: `Bearer ${apiKey}` };
    }

    function resolveContext(context = {}, fallback = {}) {
        const config = isPlainObject(context.config) ? context.config : {};
        const fallbackConfig = isPlainObject(fallback.config) ? fallback.config : {};
        const params = { ...getParams(config), ...getParams(context), ...getParams(fallbackConfig), ...getParams(fallback) };
        const merged = {
            ...fallbackConfig, ...config, ...fallback, ...context,
            params
        };
        // Keep explicit top-level values on context ahead of fallback, but never clobber them with undefined.
        for (const key of ['baseUrl', 'apiUrl', 'key', 'apiKey', 'token', 'authType', 'endpointOverride', 'signal', 'fetchImpl', 'clientId', 'client_id', 'workflow', 'workflowJson', 'workflowTemplate', 'mapping', 'workflowMapping']) {
            if (context[key] !== undefined) merged[key] = context[key];
            else if (fallback[key] !== undefined) merged[key] = fallback[key];
        }
        const baseUrlInput = getRawBaseUrlCandidate(merged, config, fallbackConfig);
        const baseUrl = normalizeBaseUrl(baseUrlInput);
        const authType = getAuthType({ ...fallbackConfig, ...config, ...merged }, params);
        const key = getApiKey(context, fallback, config, fallbackConfig);
        const fetchImpl = merged.fetchImpl || merged.fetch || root?.fetch?.bind(root) || globalThis?.fetch?.bind(globalThis);
        return {
            config: merged,
            params,
            baseUrl,
            authType,
            key,
            fetchImpl,
            signal: context.signal || fallback.signal,
            authHeaders: buildAuthHeaders(authType, key)
        };
    }

    function fromBase64(token) {
        try {
            if (typeof Buffer !== 'undefined') return Buffer.from(token, 'base64').toString('utf8');
            return decodeURIComponent(escape(atob(token)));
        } catch (_) {
            return '';
        }
    }

    function getCtxSecrets(ctx = {}) {
        const secrets = [];
        const pushBasicSecrets = (value) => {
            if (!value) return;
            secrets.push(value);
            const colonIdx = value.indexOf(':');
            if (colonIdx >= 0) {
                const pass = value.slice(colonIdx + 1);
                if (pass && pass.trim()) secrets.push(pass.trim());
            }
        };
        if (typeof ctx.key === 'string' && ctx.key.trim()) {
            const rawKey = ctx.key.trim();
            secrets.push(rawKey);
            if (ctx.authType === 'basic') {
                if (rawKey.startsWith('Basic ')) {
                    const rawToken = rawKey.slice(6).trim();
                    if (rawToken) {
                        secrets.push(rawToken);
                        pushBasicSecrets(fromBase64(rawToken));
                    }
                } else {
                    const rawToken = toBase64(rawKey);
                    if (rawToken) secrets.push(rawToken);
                    pushBasicSecrets(rawKey);
                }
            }
        }
        const orgKey = String(ctx.params?.comfyOrgApiKey || ctx.comfyOrgApiKey || '').trim();
        if (orgKey) secrets.push(orgKey);
        const authHeader = String(ctx.authHeaders?.Authorization || '').trim();
        if (authHeader) {
            const match = authHeader.match(/^(Bearer|Basic)\s+(.+)$/i);
            if (match && match[2]) {
                const token = match[2].trim();
                secrets.push(token);
                if (match[1].toLowerCase() === 'basic') pushBasicSecrets(fromBase64(token));
            }
        }
        return secrets;
    }

    async function parseErrorResponse(response, secrets, fallbackLabel) {
        let raw = '';
        try {
            if (typeof response?.text === 'function') raw = await response.text();
            else if (typeof response?.json === 'function') raw = JSON.stringify(await response.json());
        } catch (_) { /* ignore body read errors */ }
        let detail = raw;
        try {
            const json = JSON.parse(raw);
            const nodeErrors = json?.node_errors && typeof json.node_errors === 'object'
                ? JSON.stringify(json.node_errors)
                : '';
            detail = json?.error?.message
                || (typeof json?.error === 'string' ? json.error : '')
                || json?.message
                || (nodeErrors ? `node_errors: ${nodeErrors}` : '')
                || raw;
        } catch (_) { /* not JSON */ }
        const status = Number(response?.status || 0);
        const cleanDetail = sanitizeText(detail || `${fallbackLabel} HTTP ${status}`, secrets).slice(0, 400);
        const prefix = status === 401 || status === 403
            ? `ComfyUI 鉴权失败 (${status})`
            : status === 400
                ? `ComfyUI 请求或工作流校验失败 (${status})`
                : `${fallbackLabel}失败 (HTTP ${status})`;
        const error = new Error(cleanDetail && !cleanDetail.includes(prefix) ? `${prefix}: ${cleanDetail}` : prefix);
        error.status = status;
        error.code = status === 401 || status === 403 ? 'auth_error' : 'http_error';
        return error;
    }

    async function readJsonResponse(response, secrets, label) {
        if (!response || response.ok === false || Number(response.status || 0) >= 400) {
            throw await parseErrorResponse(response || {}, secrets, label);
        }
        try {
            if (typeof response.json === 'function') return await response.json();
            const text = typeof response.text === 'function' ? await response.text() : '';
            return text ? JSON.parse(text) : {};
        } catch (err) {
            throw new Error(sanitizeText(`${label}响应解析失败: ${err?.message || err}`, secrets));
        }
    }

    function safeDeepClone(value, depth = 0) {
        if (depth > MAX_JSON_DEPTH) throw new Error('工作流嵌套层级过深');
        if (value === null || typeof value !== 'object') return value;
        if (Array.isArray(value)) return value.map(item => safeDeepClone(item, depth + 1));
        const out = {};
        for (const key of Object.keys(value)) {
            if (FORBIDDEN_KEYS.has(key)) throw new Error('工作流包含不允许的键名（存在原型污染风险）');
            out[key] = safeDeepClone(value[key], depth + 1);
        }
        return out;
    }

    function assertNoForbiddenKeys(value, depth = 0) {
        if (depth > MAX_JSON_DEPTH) throw new Error('工作流嵌套层级过深');
        if (!value || typeof value !== 'object') return;
        if (Array.isArray(value)) {
            for (const item of value) assertNoForbiddenKeys(item, depth + 1);
            return;
        }
        for (const key of Object.getOwnPropertyNames(value)) {
            if (FORBIDDEN_KEYS.has(key)) throw new Error('工作流包含不允许的键名（存在原型污染风险）');
            assertNoForbiddenKeys(value[key], depth + 1);
        }
    }

    function assertStrictJsonValue(value, depth = 0) {
        if (depth > MAX_JSON_DEPTH) throw new Error('工作流嵌套层级过深');
        if (value === null) return;
        const type = typeof value;
        if (type === 'string' || type === 'boolean') return;
        if (type === 'number') {
            if (!Number.isFinite(value)) throw new Error('工作流包含非有限数值（NaN 或 Infinity）');
            return;
        }
        if (type !== 'object') {
            throw new Error('工作流包含非 JSON 可表示的值');
        }
        if (!Array.isArray(value) && !isPlainObject(value)) {
            throw new Error('工作流包含非纯 JSON 对象');
        }
        if (Object.getOwnPropertySymbols(value).length > 0) {
            throw new Error('工作流包含非 JSON 的 Symbol 键');
        }
        if (Array.isArray(value)) {
            const ownNames = Object.getOwnPropertyNames(value);
            if (ownNames.length !== value.length + 1) {
                throw new Error('工作流数组包含不允许的非索引自有属性或稀疏元素');
            }
            for (const key of ownNames) {
                if (key === 'length') continue;
                const idx = Number(key);
                if (!Number.isInteger(idx) || idx < 0 || idx >= value.length || String(idx) !== key) {
                    throw new Error('工作流数组包含不允许的非索引自有属性');
                }
            }
            for (let i = 0; i < value.length; i++) {
                const desc = Object.getOwnPropertyDescriptor(value, String(i));
                if (!desc || !Object.prototype.hasOwnProperty.call(desc, 'value')) {
                    throw new Error('工作流包含访问器属性或稀疏数组');
                }
                assertStrictJsonValue(desc.value, depth + 1);
            }
            return;
        }
        for (const key of Object.getOwnPropertyNames(value)) {
            const desc = Object.getOwnPropertyDescriptor(value, key);
            if (!desc || !Object.prototype.hasOwnProperty.call(desc, 'value')) {
                throw new Error('工作流包含不允许的访问器属性（getter/setter）');
            }
            if (FORBIDDEN_KEYS.has(key)) throw new Error('工作流包含不允许的键名（存在原型污染风险）');
            assertStrictJsonValue(desc.value, depth + 1);
        }
    }

    function byteLengthOf(text) {
        if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).byteLength;
        return text.length * 4;
    }

    /**
     * 解析并校验 ComfyUI API 格式工作流（纯 JSON，绝不执行表达式）。
     * 返回安全的深拷贝；非法结构、原型污染键或超限输入一律抛错。
     */
    function parseWorkflowJson(raw) {
        let data = raw;
        if (typeof raw === 'string') {
            if (byteLengthOf(raw) > MAX_WORKFLOW_BYTES) {
                throw new Error(`工作流 JSON 超过大小上限 (${Math.floor(MAX_WORKFLOW_BYTES / 1024)} KiB)`);
            }
            try {
                data = JSON.parse(raw);
            } catch (err) {
                throw new Error(`工作流 JSON 解析失败: ${sanitizeText(err?.message || err)}`);
            }
        }
        if (!isPlainObject(data)) {
            throw new Error('工作流必须是纯 JSON 对象（节点 ID 到节点的映射）');
        }
        assertStrictJsonValue(data);
        if (byteLengthOf(JSON.stringify(data)) > MAX_WORKFLOW_BYTES) {
            throw new Error(`工作流 JSON 超过大小上限 (${Math.floor(MAX_WORKFLOW_BYTES / 1024)} KiB)`);
        }
        const entries = Object.entries(data);
        for (const [nodeId, node] of entries) {
            if (!nodeId || FORBIDDEN_KEYS.has(nodeId)) {
                throw new Error('工作流包含非法节点 ID');
            }
            if (!isPlainObject(node)) {
                throw new Error(`节点 ${nodeId} 必须是对象`);
            }
            if (typeof node.class_type !== 'string' || !node.class_type.trim()) {
                throw new Error(`节点 ${nodeId} 缺少有效的 class_type`);
            }
            if (!isPlainObject(node.inputs)) {
                throw new Error(`节点 ${nodeId} 缺少有效的 inputs 对象`);
            }
        }
        return safeDeepClone(data);
    }

    function naturalNodeIdCompare(a, b) {
        const na = Number(a);
        const nb = Number(b);
        if (Number.isFinite(na) && Number.isFinite(nb) && String(na) === String(a) && String(nb) === String(b)) {
            return na - nb;
        }
        return String(a).localeCompare(String(b));
    }

    /**
     * 自动识别常见 ComfyUI 节点，供 UI 展示或用户配置映射时参考。
     */
    function inspectWorkflowNodes(workflow) {
        const wf = parseWorkflowJson(workflow);
        const ids = Object.keys(wf).sort(naturalNodeIdCompare);
        const byClass = {
            CLIPTextEncode: [],
            EmptyLatentImage: [],
            EmptySD3LatentImage: [],
            KSampler: [],
            CheckpointLoaderSimple: []
        };
        const nodes = [];
        const textNodes = [];
        const latentNodes = [];
        const samplerNodes = [];
        const checkpointNodes = [];

        for (const id of ids) {
            const node = wf[id];
            const classType = node.class_type.trim();
            const title = typeof node._meta?.title === 'string' ? node._meta.title : '';
            if (hasOwn(byClass, classType)) byClass[classType].push(id);
            const info = { id, classType, class_type: classType, title, fields: Object.keys(node.inputs) };
            nodes.push(info);
            if (classType === 'CLIPTextEncode') textNodes.push({ id, title });
            else if (LATENT_CLASS_TYPES.has(classType)) latentNodes.push(id);
            else if (SAMPLER_CLASS_TYPES.has(classType)) samplerNodes.push(id);
            else if (classType === 'CheckpointLoaderSimple') checkpointNodes.push(id);
        }

        let positiveNodeId = null;
        let negativeNodeId = null;
        const unassigned = [];
        for (const item of textNodes) {
            if (/negative|neg\b|负面|反向/i.test(item.title)) {
                if (!negativeNodeId) negativeNodeId = item.id;
            } else if (/positive|pos\b|正面/i.test(item.title)) {
                if (!positiveNodeId) positiveNodeId = item.id;
            } else {
                unassigned.push(item.id);
            }
        }
        for (const id of unassigned) {
            if (!positiveNodeId) positiveNodeId = id;
            else if (!negativeNodeId) negativeNodeId = id;
        }

        const latentNodeId = latentNodes[0] || null;
        const samplerNodeId = samplerNodes[0] || null;
        const modelNodeId = checkpointNodes[0] || null;
        const seedField = samplerNodeId
            ? (hasOwn(wf[samplerNodeId].inputs, 'seed') ? 'seed' : (hasOwn(wf[samplerNodeId].inputs, 'noise_seed') ? 'noise_seed' : 'seed'))
            : null;

        const suggestions = {
            positiveNodeId,
            positiveField: positiveNodeId ? 'text' : null,
            negativeNodeId,
            negativeField: negativeNodeId ? 'text' : null,
            widthNodeId: latentNodeId,
            widthField: latentNodeId ? 'width' : null,
            heightNodeId: latentNodeId,
            heightField: latentNodeId ? 'height' : null,
            seedNodeId: samplerNodeId,
            seedField: seedField,
            modelNodeId,
            modelField: modelNodeId ? 'ckpt_name' : null
        };

        return {
            nodeCount: nodes.length,
            nodes,
            byClass,
            positiveNodes: positiveNodeId ? [positiveNodeId] : (textNodes[0] ? [textNodes[0].id] : []),
            negativeNodes: negativeNodeId ? [negativeNodeId] : [],
            latentNodes,
            samplerNodes,
            checkpointNodes,
            suggestions
        };
    }

    function readMappingValue(values, kind) {
        if (!isPlainObject(values)) return undefined;
        switch (kind) {
            case 'positive':
                return values.positive !== undefined ? values.positive : (values.prompt !== undefined ? values.prompt : values.positivePrompt);
            case 'negative':
                return values.negative !== undefined ? values.negative : values.negativePrompt;
            case 'width':
                return values.width;
            case 'height':
                return values.height;
            case 'seed':
                return values.seed;
            case 'model':
                return values.model !== undefined ? values.model : values.ckptName;
            default:
                return undefined;
        }
    }

    function normalizeMappedValue(kind, value) {
        if ((kind === 'width' || kind === 'height' || kind === 'seed') && (typeof value === 'number' || (typeof value === 'string' && value.trim() !== ''))) {
            const num = Number(value);
            if (Number.isFinite(num)) return kind === 'seed' ? Math.floor(num) : Math.round(num);
        }
        return value;
    }

    /**
     * 按明确映射深拷贝写入工作流，绝不修改原模板。
     * mapping 支持 { positiveNodeId, positiveField, negativeNodeId, negativeField,
     * widthNodeId, widthField, heightNodeId, heightField, seedNodeId, seedField, modelNodeId, modelField }。
     */
    function applyWorkflowMapping(workflow, mapping, values) {
        const wf = parseWorkflowJson(workflow);
        if (mapping !== undefined && mapping !== null && !isPlainObject(mapping)) {
            throw new Error('工作流映射 mapping 必须是对象');
        }
        const map = mapping || {};
        for (const kind of MAPPING_KINDS) {
            const nodeIdRaw = map[`${kind}NodeId`];
            const fieldRaw = map[`${kind}Field`];
            const nodeId = nodeIdRaw !== undefined && nodeIdRaw !== null ? String(nodeIdRaw).trim() : '';
            const field = fieldRaw !== undefined && fieldRaw !== null ? String(fieldRaw).trim() : '';
            const value = readMappingValue(values, kind);
            if (!nodeId && !field) continue;
            if (!nodeId || !field) continue; // 未明确配置的项不写入
            if (FORBIDDEN_KEYS.has(field) || FORBIDDEN_KEYS.has(nodeId)) {
                throw new Error('映射字段包含不允许的键名');
            }
            if (value === undefined || value === null) continue;
            if (!hasOwn(wf, nodeId) || !isPlainObject(wf[nodeId]?.inputs)) {
                throw new Error(`工作流映射目标节点不存在: ${nodeId}`);
            }
            wf[nodeId].inputs[field] = normalizeMappedValue(kind, value);
        }
        return wf;
    }

    function getWorkflowSource(request, context) {
        const candidates = [
            request.workflow, request.workflowJson, request.workflowTemplate,
            request.params?.workflow, request.params?.workflowJson, request.params?.workflowTemplate,
            context.workflow, context.workflowJson, context.workflowTemplate,
            context.params?.workflow, context.params?.workflowJson, context.params?.workflowTemplate,
            context.config?.workflow, context.config?.workflowJson, context.config?.workflowTemplate
        ];
        return candidates.find(value => (typeof value === 'string' && value.trim()) || isPlainObject(value));
    }

    function getMappingSource(request, context) {
        const candidates = [
            request.mapping, request.workflowMapping,
            request.params?.mapping, request.params?.workflowMapping, request.params?.nodeMapping,
            context.mapping, context.workflowMapping,
            context.params?.mapping, context.params?.workflowMapping, context.params?.nodeMapping,
            context.config?.mapping, context.config?.workflowMapping
        ];
        return candidates.find(value => isPlainObject(value)) || null;
    }

    function parseDimensions(request, context, params) {
        let width = request.width ?? params.width;
        let height = request.height ?? params.height;
        const size = request.size || context.size || params.size;
        if (size && typeof size === 'object') {
            width = width ?? size.width;
            height = height ?? size.height;
        } else if (typeof size === 'string') {
            const match = size.match(/(\d+)\s*[x×*]\s*(\d+)/i);
            if (match) {
                width = width ?? Number(match[1]);
                height = height ?? Number(match[2]);
            } else if (size === '竖图' || size === '竖') {
                width = width ?? 832;
                height = height ?? 1216;
            } else if (size === '横图' || size === '横') {
                width = width ?? 1216;
                height = height ?? 832;
            } else if (size === '方图' || size === '方' || size.toLowerCase() === 'square') {
                width = width ?? 1024;
                height = height ?? 1024;
            }
        }
        return { width, height };
    }

    function randomSeed() {
        try {
            if (root?.crypto?.getRandomValues) {
                const buf = new Uint32Array(1);
                root.crypto.getRandomValues(buf);
                return buf[0];
            }
        } catch (_) { /* fallback below */ }
        return Math.floor(Math.random() * 4294967295);
    }

    function validate(config = {}, key = '') {
        const errors = [];
        try {
            const cfg = isPlainObject(config.config) ? { ...config.config, ...config } : config;
            normalizeEndpoint(cfg);
        } catch (err) {
            errors.push(sanitizeText(err?.message || err, [key]));
        }
        const cfg = isPlainObject(config.config) ? { ...config.config, ...config } : config;
        const authType = getAuthType(cfg, getParams(cfg));
        const apiKey = String(key || getApiKey(cfg) || '').trim();
        if (authType !== 'none' && !apiKey) errors.push('当前鉴权方式需要填写 API Key');
        const workflowSource = getWorkflowSource(cfg, cfg);
        if (workflowSource !== undefined) {
            try {
                parseWorkflowJson(workflowSource);
            } catch (err) {
                errors.push(sanitizeText(err?.message || err, [apiKey]));
            }
        }
        return { valid: errors.length === 0, ok: errors.length === 0, errors, error: errors[0] || null };
    }

    async function probe(context = {}) {
        const ctx = resolveContext(context);
        const startedAt = Date.now();
        const { systemStatsUrl } = normalizeEndpoint([ctx.config, context]);
        if (typeof ctx.fetchImpl !== 'function') {
            return { ok: false, reachable: false, authFailed: false, error: '当前环境不支持 fetch', message: '当前环境不支持 fetch' };
        }
        try {
            const response = await ctx.fetchImpl(systemStatsUrl, {
                method: 'GET',
                headers: { Accept: 'application/json', ...ctx.authHeaders },
                redirect: 'error',
                signal: ctx.signal
            });
            const status = Number(response?.status || 0);
            if (!response || response.ok === false || status >= 400) {
                const err = await parseErrorResponse(response, ctx.key, '连通性检测');
                return {
                    ok: false,
                    reachable: status > 0,
                    authFailed: status === 401 || status === 403,
                    status,
                    latencyMs: Math.max(0, Date.now() - startedAt),
                    error: err.message,
                    message: err.message
                };
            }
            const payload = await readJsonResponse(response, ctx.key, '连通性检测');
            const ramTotal = Number(payload?.system?.ram_total);
            return {
                ok: true,
                reachable: true,
                authFailed: false,
                status: status || 200,
                latencyMs: Math.max(0, Date.now() - startedAt),
                system: payload?.system || null,
                devices: Array.isArray(payload?.devices) ? payload.devices : [],
                message: payload?.system?.comfyui_version
                    ? `连接成功（ComfyUI ${payload.system.comfyui_version}）`
                    : '连接成功'
            };
        } catch (err) {
            const message = sanitizeText(err?.message || String(err), [ctx.key]);
            return {
                ok: false,
                reachable: false,
                authFailed: false,
                latencyMs: Math.max(0, Date.now() - startedAt),
                error: message,
                message
            };
        }
    }

    async function listModels(context = {}) {
        let ctx;
        try {
            ctx = resolveContext(context);
        } catch (_) {
            return [];
        }
        const { objectInfoUrl } = normalizeEndpoint([ctx.config, context]);
        if (typeof ctx.fetchImpl !== 'function') return [];
        try {
            const response = await ctx.fetchImpl(objectInfoUrl, {
                method: 'GET',
                headers: { Accept: 'application/json', ...ctx.authHeaders },
                redirect: 'error',
                signal: ctx.signal
            });
            if (!response || response.ok === false || Number(response.status || 0) >= 400) return [];
            const payload = await response.json();
            const ckpt = payload?.CheckpointLoaderSimple?.input?.required?.ckpt_name;
            const list = Array.isArray(ckpt) && Array.isArray(ckpt[0]) ? ckpt[0] : [];
            return list.filter(name => typeof name === 'string' && name.trim()).map(name => name.trim());
        } catch (_) {
            return [];
        }
    }

    function buildSeedreamEditWorkflow(request = {}, params = {}, uploadedImageName = '') {
        const model = String(request.model || params.seedreamModel || 'seedream 5.0 lite').trim() || 'seedream 5.0 lite';
        const isPro = /pro/i.test(model);
        const prompt = String(request.prompt ?? request.tag ?? params.prompt ?? '').trim();
        if (!prompt) throw new Error('图生图提示词不能为空');
        const sizePreset = String(params.seedreamSizePreset || (isPro ? '(1K) 832x1248 (2:3)' : '(2K) 1728x2304 (3:4)')).trim();
        const rawSeed = request.seed ?? params.seed;
        let seed = (rawSeed === undefined || rawSeed === null || rawSeed === '' || !Number.isFinite(Number(rawSeed)) || Number(rawSeed) < 0)
            ? randomSeed()
            : Math.floor(Number(rawSeed));
        // ComfyUI 节点 seed 合法范围为 [0, 2147483647]（int32）；保留范围内值，仅归一化越界值。
        const MAX_INT32_SEED = 2147483647;
        if (seed > MAX_INT32_SEED) {
            seed = seed % (MAX_INT32_SEED + 1);
        }
        const nodeInputs = {
            prompt,
            model,
            'model.size_preset': sizePreset,
            'model.width': isPro ? 1024 : 2048,
            'model.height': isPro ? 1536 : 2304,
            'model.seed': seed,
            'model.watermark': false,
            'model.thinking': true,
            'model.images.image_1': ['1', 0]
        };
        if (isPro) {
            nodeInputs['model.prompt_optimization'] = 'standard';
        } else {
            nodeInputs['model.max_images'] = 1;
            nodeInputs['model.fail_on_partial'] = false;
        }
        return {
            '1': { class_type: 'LoadImage', inputs: { image: uploadedImageName } },
            '2': { class_type: 'ByteDanceSeedreamNodeV3', inputs: nodeInputs },
            '3': { class_type: 'SaveImage', inputs: { images: ['2', 0], filename_prefix: 'rphub_seedream' } }
        };
    }

    function dataUrlToBlob(inputImage) {
        if (typeof Blob === 'undefined') throw new Error('当前环境不支持图片上传');
        if (inputImage instanceof Blob) return inputImage;
        const raw = String(inputImage || '').trim();
        if (!raw) throw new Error('缺少参考图数据（inputImage）');
        const match = raw.match(/^data:([^;,]+)?(?:;base64)?,(.*)$/s);
        const mime = (match && match[1]) || 'image/png';
        const b64 = match ? match[2] : raw;
        if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) throw new Error('无效的参考图数据');
        const bin = atob(b64.replace(/\s+/g, ''));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Blob([bytes], { type: mime });
    }

    function makeUniqueUploadFilename(mimeType) {
        const mime = String(mimeType || '').toLowerCase();
        const ext = mime === 'image/jpeg' || mime === 'image/jpg'
            ? '.jpg'
            : (mime === 'image/webp' ? '.webp' : '.png');
        let token = '';
        try {
            if (root?.crypto?.randomUUID) token = root.crypto.randomUUID().replace(/-/g, '');
        } catch (_) { /* fallback below */ }
        if (!token) token = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
        return `rphub_ref_${token}${ext}`;
    }

    async function uploadComfyImage(ctx, inputImage, signal) {
        if (typeof FormData === 'undefined') throw new Error('当前环境不支持图片上传');
        const secrets = getCtxSecrets(ctx);
        const blob = dataUrlToBlob(inputImage);
        const filename = makeUniqueUploadFilename(blob.type);
        const form = new FormData();
        form.append('type', 'input');
        form.append('overwrite', 'false');
        form.append('image', blob, filename);
        let response;
        try {
            response = await ctx.fetchImpl(`${ctx.baseUrl}/upload/image`, {
                method: 'POST',
                headers: { Accept: 'application/json', ...ctx.authHeaders },
                redirect: 'error',
                body: form,
                signal
            });
        } catch (err) {
            const error = new Error(sanitizeText(`ComfyUI 参考图上传网络异常: ${err?.message || err}`, secrets));
            error.code = err?.name === 'AbortError' ? 'ABORTED' : 'network_error';
            if (err?.name === 'AbortError') error.name = 'AbortError';
            throw error;
        }
        const payload = await readJsonResponse(response, secrets, 'ComfyUI 参考图上传');
        const name = String(payload?.name || payload?.filename || '').trim();
        if (!name) throw new Error('ComfyUI 参考图上传未返回文件名');
        const subfolder = String(payload?.subfolder || '').trim().replace(/^\/+|\/+$/g, '');
        return subfolder ? `${subfolder}/${name}` : name;
    }

    async function submit(request = {}, context = {}) {
        // image-generation.js 调用 submit(payload, payload)，直接使用单参时也需兼容配置对象。
        const secondIsSame = context === request || !context || Object.keys(context).length === 0;
        const ctx = resolveContext(secondIsSame ? request : context, request);
        const { promptUrl } = normalizeEndpoint([ctx.config, context, request]);
        if (typeof ctx.fetchImpl !== 'function') throw new Error('当前环境不支持 fetch');

        const workflowMode = String(request.workflowMode || ctx.params.workflowMode || '').trim();
        const seedreamEdit = workflowMode === 'seedream-edit';
        let workflow;
        if (seedreamEdit) {
            const inputImage = request.inputImage ?? ctx.params.inputImage;
            if (!inputImage) throw new Error('Seedream 图生图需要参考图（inputImage）');
            const uploadedName = await uploadComfyImage(ctx, inputImage, request.signal || ctx.signal);
            workflow = buildSeedreamEditWorkflow(request, ctx.params, uploadedName);
        } else {
            const template = getWorkflowSource(request, ctx.config);
            if (template === undefined) {
                throw new Error('未配置 ComfyUI 工作流 JSON（workflow）');
            }

            const mapping = getMappingSource(request, ctx.config);
            let values;
            if (isPlainObject(request.values) || isPlainObject(ctx.params.values)) {
                values = { ...(isPlainObject(ctx.params.values) ? ctx.params.values : {}), ...(isPlainObject(request.values) ? request.values : {}) };
            } else {
                const dims = parseDimensions(request, ctx.config, ctx.params);
                const rawSeed = request.seed ?? request.params?.seed ?? ctx.params.seed ?? ctx.config.seed ?? context.seed;
                const seed = (rawSeed === undefined || rawSeed === null || rawSeed === '' || Number(rawSeed) < 0)
                    ? randomSeed()
                    : rawSeed;
                values = {
                    positive: request.prompt ?? request.tag ?? ctx.params.prompt ?? '',
                    negative: request.negativePrompt ?? request.negative ?? ctx.params.negativePrompt ?? '',
                    width: dims.width,
                    height: dims.height,
                    seed,
                    model: request.model || ctx.config.model || ctx.params.model || ''
                };
            }

            const parsedTemplate = parseWorkflowJson(template);
            let effectiveMapping;
            if (mapping && Object.keys(mapping).length > 0) {
                effectiveMapping = mapping;
            } else {
                effectiveMapping = { ...inspectWorkflowNodes(parsedTemplate).suggestions };
                if (!values.model) {
                    delete effectiveMapping.modelNodeId;
                    delete effectiveMapping.modelField;
                }
                if (!values.negative) {
                    delete effectiveMapping.negativeNodeId;
                    delete effectiveMapping.negativeField;
                }
            }
            workflow = (effectiveMapping && Object.keys(effectiveMapping).length > 0)
                ? applyWorkflowMapping(parsedTemplate, effectiveMapping, values)
                : parsedTemplate;
        }

        const clientId = String(
            request.client_id ?? request.clientId
            ?? ctx.params.client_id ?? ctx.params.clientId
            ?? ctx.config.client_id ?? ctx.config.clientId
            ?? defaultClientId
        );
        const orgApiKey = String(ctx.params.comfyOrgApiKey || '').trim();
        const submitBody = { prompt: workflow, client_id: clientId };
        if (orgApiKey) submitBody.extra_data = { api_key_comfy_org: orgApiKey };

        const secrets = getCtxSecrets(ctx);
        let response;
        try {
            response = await ctx.fetchImpl(promptUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                    ...ctx.authHeaders
                },
                redirect: 'error',
                body: JSON.stringify(submitBody),
                signal: request.signal || ctx.signal
            });
        } catch (err) {
            const error = new Error(sanitizeText(`ComfyUI 提交网络异常: ${err?.message || err}`, secrets));
            error.code = error.name === 'AbortError' || err?.name === 'AbortError' ? 'ABORTED' : 'network_error';
            if (err?.name === 'AbortError') error.name = 'AbortError';
            throw error;
        }
        const payload = await readJsonResponse(response, secrets, 'ComfyUI 任务提交');
        if (payload?.node_errors && typeof payload.node_errors === 'object' && Object.keys(payload.node_errors).length > 0) {
            throw new Error(sanitizeText(`工作流节点校验失败: ${JSON.stringify(payload.node_errors)}`, secrets));
        }
        const promptId = payload?.prompt_id || payload?.id;
        if (!promptId) {
            const msg = sanitizeText(payload?.error?.message || payload?.error || payload?.message || 'ComfyUI 未返回 prompt_id', secrets);
            throw new Error(String(msg));
        }
        return {
            status: 'queued',
            id: String(promptId),
            jobId: String(promptId),
            remoteJobId: String(promptId),
            promptId: String(promptId),
            prompt_id: String(promptId),
            number: payload?.number ?? null,
            clientId
        };
    }

    function extractExecutionError(entry, secrets = []) {
        const messages = Array.isArray(entry?.status?.messages) ? entry.status.messages : [];
        for (const msg of messages) {
            const type = Array.isArray(msg) ? msg[0] : '';
            const data = Array.isArray(msg) ? msg[1] : null;
            if (String(type).toLowerCase().includes('error')) {
                const detail = data?.exception_message || data?.message || (typeof data === 'string' ? data : JSON.stringify(data));
                if (detail) return sanitizeText(detail, secrets);
            }
        }
        if (entry?.error) return sanitizeText(typeof entry.error === 'string' ? entry.error : JSON.stringify(entry.error), secrets);
        return '';
    }

    // 单次状态查询：不内置循环，重试/超时/取消由 image-generation.js 控制。
    async function poll(task, context = {}) {
        const ctx = resolveContext(context, isPlainObject(task) ? task : {});
        const secrets = getCtxSecrets(ctx);
        const { historyUrl } = normalizeEndpoint([ctx.config, context, isPlainObject(task) ? task : {}]);
        const promptId = typeof task === 'string' || typeof task === 'number'
            ? String(task)
            : String(task?.promptId || task?.prompt_id || task?.id || task?.jobId || '');
        if (!promptId) throw new Error('缺少 ComfyUI prompt_id');
        if (typeof ctx.fetchImpl !== 'function') throw new Error('当前环境不支持 fetch');

        let response;
        try {
            response = await ctx.fetchImpl(historyUrl(promptId), {
                method: 'GET',
                headers: { Accept: 'application/json', ...ctx.authHeaders },
                redirect: 'error',
                signal: context.signal || ctx.signal
            });
        } catch (err) {
            const error = new Error(sanitizeText(`ComfyUI 状态查询网络异常: ${err?.message || err}`, secrets));
            error.code = err?.name === 'AbortError' ? 'ABORTED' : 'network_error';
            if (err?.name === 'AbortError') error.name = 'AbortError';
            throw error;
        }
        const history = await readJsonResponse(response, secrets, 'ComfyUI 状态查询');
        const entry = (history && typeof history === 'object' && hasOwn(history, promptId)) ? history[promptId] : null;
        if (!entry || typeof entry !== 'object') {
            return { status: 'queued', id: promptId, promptId };
        }

        const statusObj = (entry.status && typeof entry.status === 'object') ? entry.status : {};
        const statusStr = String(statusObj.status_str || entry.status_str || '').toLowerCase();
        const messages = Array.isArray(statusObj.messages) ? statusObj.messages : [];
        const hasErrorMessage = messages.some(m => Array.isArray(m) && /error/i.test(String(m[0])));

        if (statusStr === 'error' || statusStr === 'failed' || hasErrorMessage || entry.error) {
            const detail = extractExecutionError(entry, secrets) || 'ComfyUI 执行失败';
            return {
                status: 'failed',
                id: promptId,
                promptId,
                error: sanitizeText(detail, secrets),
                message: sanitizeText(detail, secrets)
            };
        }

        if (statusStr === 'queued' || statusStr === 'pending') {
            return { status: 'queued', id: promptId, promptId };
        }

        if (statusStr === 'success' || statusStr === 'succeeded' || statusStr === 'done' || statusObj.completed === true || statusStr === 'completed') {
            const images = [];
            const outputs = (entry.outputs && typeof entry.outputs === 'object') ? entry.outputs : {};
            for (const key of Object.keys(outputs)) {
                const out = outputs[key];
                if (out && Array.isArray(out.images)) {
                    for (const img of out.images) {
                        if (img && img.filename) {
                            images.push({
                                filename: String(img.filename),
                                subfolder: String(img.subfolder || ''),
                                type: String(img.type || 'output'),
                                nodeId: key
                            });
                        }
                    }
                }
            }
            const first = images[0];
            const imageUrl = first
                ? buildViewUrl(ctx.baseUrl, first)
                : (typeof entry.imageUrl === 'string' ? entry.imageUrl : '');
            return {
                status: 'done',
                id: promptId,
                promptId,
                images,
                outputs,
                imageUrl
            };
        }

        return { status: 'running', id: promptId, promptId };
    }

    // 下载 /view 图片并转为 Blob；仅当与 Base URL 同源时附带鉴权头。
    async function resolveImage(job, context = {}) {
        const ctx = resolveContext(context, isPlainObject(job) ? job : {});
        const { viewUrl: viewUrlFn, baseUrl } = normalizeEndpoint([ctx.config, context]);
        if (typeof ctx.fetchImpl !== 'function') throw new Error('当前环境不支持 fetch');

        let targetUrl = '';
        if (typeof job === 'string' && job.trim()) {
            targetUrl = new URL(job.trim(), `${baseUrl}/`).href;
        } else if (isPlainObject(job)) {
            if (typeof job.imageUrl === 'string' && job.imageUrl.trim()) {
                targetUrl = new URL(job.imageUrl, `${baseUrl}/`).href;
            } else {
                const img = isPlainObject(job.image) ? job.image
                    : (Array.isArray(job.images) && job.images.length > 0 ? job.images[0]
                        : (job.filename ? job : null));
                if (img?.filename) targetUrl = viewUrlFn(img);
            }
        }
        if (!targetUrl) throw new Error('ComfyUI 结果中没有可下载的图片信息');

        const parsedTarget = new URL(targetUrl);
        if (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') {
            throw new Error('图片地址仅支持 http/https 协议');
        }
        const baseOrigin = new URL(baseUrl).origin;
        const sameOrigin = parsedTarget.origin === baseOrigin;
        const headers = { Accept: 'image/*' };
        if (sameOrigin) Object.assign(headers, ctx.authHeaders);

        const secrets = getCtxSecrets(ctx);
        let response;
        try {
            response = await ctx.fetchImpl(parsedTarget.href, {
                method: 'GET',
                headers,
                credentials: sameOrigin ? 'same-origin' : 'omit',
                redirect: sameOrigin ? 'error' : 'follow',
                signal: context.signal || ctx.signal
            });
        } catch (err) {
            const error = new Error(sanitizeText(`ComfyUI 图片下载网络异常: ${err?.message || err}`, secrets));
            error.code = err?.name === 'AbortError' ? 'ABORTED' : 'network_error';
            if (err?.name === 'AbortError') error.name = 'AbortError';
            throw error;
        }
        if (!response || response.ok === false || Number(response.status || 0) >= 400) {
            throw await parseErrorResponse(response || {}, secrets, 'ComfyUI 图片下载');
        }
        let blob;
        try {
            blob = await response.blob();
        } catch (err) {
            const error = new Error(sanitizeText(`ComfyUI 图片响应读取失败: ${err?.message || err}`, secrets));
            error.code = err?.name === 'AbortError' ? 'ABORTED' : 'network_error';
            if (err?.name === 'AbortError') error.name = 'AbortError';
            throw error;
        }
        const headerType = response.headers?.get ? response.headers.get('content-type') : '';
        const mimeType = blob.type || headerType || 'image/png';
        return {
            blob,
            mimeType,
            imageUrl: parsedTarget.href,
            displayUrl: parsedTarget.href
        };
    }

    return {
        id: DRIVER_ID,
        capabilities: CAPABILITIES,
        AUTH_TYPES: AUTH_TYPES.slice(),
        MAX_WORKFLOW_BYTES,
        parseWorkflowJson,
        inspectWorkflowNodes,
        applyWorkflowMapping,
        normalizeEndpoint,
        sanitizeError: (err, secrets = []) => sanitizeText(err?.message || err, secrets),
        validate,
        probe,
        listModels,
        submit,
        poll,
        resolveImage
    };
});
