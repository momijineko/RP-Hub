// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10253,
    forkVersion: '0.11.0',
    title: 'RP-Hub 2.0.7 · 二开 0.11.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.11.0

- 在 OpenAI 兼容图像协议（openai-images） 与 AIHubMix 生图设置中新增「内容审核 moderation（可选）」选项，支持默认（不传递）、\`auto\`（标准审核）、\`low\`（放宽审核）。
- 获取模型列表时自动过滤掉非生图模型（聊天、向量、语音、审核等），仅保留常见生图模型；若返回结果中无常见生图模型则兜底保留全部。
- OpenAI 兼容图像协议 / AIHubMix 的「生图比例」新增 \`auto\`（自动） 选项，并新增「输出分辨率」档位（\`1K\` / \`2K\` / \`4K\`）；同时为 GPT 生图模型（\`gpt-image\`、\`chatgpt-image\`、\`dall-e\`）修正 1K 竖/横图映射为标准 \`1024x1536\` / \`1536x1024\`（方图 \`1024x1024\`）。

#### 更新时间：2026/12/31
    `
});
