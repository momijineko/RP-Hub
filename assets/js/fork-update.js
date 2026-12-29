// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10251,
    forkVersion: '0.10.2',
    title: 'RP-Hub 2.0.7 · 二开 0.10.2',
    content: `
### RP-Hub 2.0.7 · 二开 0.10.2

- 生图模块支持在 Android/iOS APK 中直连无 CORS 接口（如 \`https://lrp.neko.ren/aihub/v1\`）：
- 在 \`api-utils.js\` 导出 \`RPHubApiClient.fetchWithNativeFallback\`（标准 \`fetch(input, init)\` 签名），复用 PR #26 已审查的 \`nativeHttpOrigins\` 缓存、仅在缺少 \`Access-Control-Allow-Origin\` 时持久化、GET-only 回退不重放计费 POST、\`AbortSignal\` 竞态与响应头规范化。
- 在 \`app.js\` 创建 \`imageGenerationService\` 时注入该 \`fetchImpl\`；非 JSON 字符串与 \`FormData\`/二进制请求仍保持走标准 \`fetch\`。
- 浏览器端与支持 CORS 的生图接口行为不变。

#### 更新时间：2026/12/30
    `
});
