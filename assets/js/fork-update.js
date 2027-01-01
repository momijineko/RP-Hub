// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10253,
    forkVersion: '0.11.0',
    title: 'RP-Hub 2.0.7 · 二开 0.11.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.11.0

- 修复 \`setup()\` 未导出 \`activeImageProtocolDriver\` 导致 OpenAI 兼容 / AIHubMix / ComfyUI / NovelAI / SD WebUI 的协议专属生图设置项（包括内置快捷风格预设）无法显示的问题。
- 在 OpenAI 兼容图像协议 与 AIHubMix 生图设置中新增「内容审核」选项，支持默认（不传递）、\`auto\`（标准审核）、\`low\`（放宽审核）。
- 获取模型列表时自动过滤非生图模型（聊天、向量、语音、审核等），仅保留常见生图模型；若无法识别则兜底保留全部。
- OpenAI 兼容图像协议 / AIHubMix 的「生图比例」新增 \`auto\`（自动），并新增「输出分辨率」档位（\`1K\` / \`2K\` / \`4K\`）；GPT 生图模型 1K 竖/横图修正为标准 \`1024x1536\` / \`1536x1024\`（方图 \`1024x1024\`）。
- 简化生图设置项标签文案，去掉多余的「可选」与内部字段名。
- 将移动端原生 HTTP 生图请求的读取超时从 \`120\` 秒提升至 \`240\` 秒（连接超时 \`30\` 秒），降低慢速 GPT / 高分辨率生图超时概率。

#### 更新时间：2026/12/31
    `
});
