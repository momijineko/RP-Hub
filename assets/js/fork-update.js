// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10254,
    forkVersion: '0.11.1',
    title: 'RP-Hub 2.0.7 · 二开 0.11.1',
    content: `
### RP-Hub 2.0.7 · 二开 0.11.1

- 修复聊天正文中插入的生图卡片在使用 \`auto\` 自动比例时仍固定为竖图比例占位（\`832 / 1216\`）的问题，改为默认正方形占位并在图片加载完成后按实际宽高（\`naturalWidth / naturalHeight\`）自适应更新容器比例。
- 保存生成记录时一并记录图片的实际 \`width\` / \`height\`（若有），历史记录重进或刷新时可直接按真实比例渲染，减少横图/方图留白。

#### 更新时间：2027/01/01
    `
});
