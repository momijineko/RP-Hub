// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10246,
    forkVersion: '0.9.7',
    title: 'RP-Hub 2.0.7 · 二开 0.9.7',
    content: `
### RP-Hub 2.0.7 · 二开 0.9.7

- 临时停用 PR 上的 Codex 自动审查触发器（保留 \`scripts/check-review.mjs\` 及测试代码），避免机器人月度配额耗尽时卡住合并；后续配额恢复时取消注释即可快速启用。

#### 更新时间：2026/12/27
    `
});
