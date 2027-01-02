// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10261,
    forkVersion: '0.17.0',
    title: 'RP-Hub 2.0.7 · 二开 0.17.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.17.0

- 为 OpenAI Images 兼容 与 AIHubMix 驱动补齐真正的图生图编辑接口（\`POST /images/edits\`），并声明支持图生图精修。
- 现在无论选择官方 AIHubMix、OpenAI Images 还是自定义站点（\`custom-*\`），都可以直接用作「两段式图生图精修」的第二段，不再提示“暂不支持图生图精修”。

#### 更新时间：2027/01/02
    `
});
