// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10253,
    forkVersion: '0.11.0',
    title: 'RP-Hub 2.0.7 · 二开 0.11.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.11.0

- 在 OpenAI 兼容图像协议（openai-images） 与 AIHubMix 生图设置中新增「内容审核 moderation（可选）」选项，支持选择：
- 默认（不传递该参数）
- \`auto\`（标准审核）
- \`low\`（放宽审核）
- 底层仅在值为 \`auto\` 或 \`low\` 时向请求体写入 \`moderation\` 字段，未设置或非法值不发送，不影响现有及其他模型请求。

#### 更新时间：2026/12/31
    `
});
