// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10250,
    forkVersion: '0.10.1',
    title: 'RP-Hub 2.0.7 · 二开 0.10.1',
    content: `
### RP-Hub 2.0.7 · 二开 0.10.1

- 修复「帮我回复」使用 DeepSeek V4.1 Flash 等模型报「选项格式不正确，请重试。」：
- \`api-utils.js\` 支持透传 \`response_format\` 参数；「帮我回复」默认请求 \`response_format: { type: 'json_object' }\`（若接口明确拒绝该参数则自动回退重试一次）。
- 兼容模型在 JSON 外包裹说明文字或 Markdown 代码块的情况，优先提取其中的 \`suggestions\` JSON 对象。
- 修复移动端 APK 连接无 CORS 头接口（如 \`amr-link.open-design.ai\`）报 \`Failed to fetch\`：
- 保持浏览器端与支持 CORS 的服务商默认走原生 \`fetch\`（完整保留流式 SSE 输出）。
- 仅在 Capacitor 原生平台（Android / iOS APK）且 \`fetch\` 触发 \`TypeError\`（如 CORS 拦截）时，自动回退到 \`CapacitorHttp.request\` 绕过 WebView CORS；流式请求回退时自动转为 \`stream: false\` 完整响应。

#### 更新时间：2026/12/30
    `
});
