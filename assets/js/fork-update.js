// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10239,
    forkVersion: '0.9.0',
    title: 'RP-Hub 2.0.7 · 二开 0.9.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.9.0

- NovelAI 官方直连生图现已支持直接复用 NAI 预设画风（自动按模型过滤 V5 不支持的风格，支持 hentai 别名归一化）。
- SD WebUI / Forge 生图现已支持复用 NAI 预设画风，并自动将 NAI 数值权重 syntax（weight::text::）转换为 SD 兼容权重格式（(text:weight)）。
- 所有自定义画风 / 风格描述输入框（包括 OpenAI Images、AIHubMix、自定义服务商以及 STA1N NAI 的自定义模式）新增 6 个一键填入的默认风格预设（清新韩漫、日系动漫、GalGame 立绘、2.5D 唯美厚涂、水彩手绘、电影写实）与清空按钮。

#### 更新时间：2026/12/25
    `
});
