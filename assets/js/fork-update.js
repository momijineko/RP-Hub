// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10252,
    forkVersion: '0.10.3',
    title: 'RP-Hub 2.0.7 · 二开 0.10.3',
    content: `
### RP-Hub 2.0.7 · 二开 0.10.3

- 修复旧版角色卡封面显示为紫粉渐变「生成失败」占位图的问题：当角色卡封面仍使用旧版 \`https://nai.sta1n.cn/generate?tag=...&token=...\` 在线直链且原密钥已失效时，应用会在启动或更新 STA1N NAI 密钥后，自动使用当前有效密钥重新拉取封面并转为本地 \`data:image/...\` 图片保存。
- 本地化后封面不再依赖旧在线链接或密钥，后续更换密钥或离线打开角色卡也能正常显示。

#### 更新时间：2026/12/31
    `
});
