// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10248,
    forkVersion: '0.9.9',
    title: 'RP-Hub 2.0.7 · 二开 0.9.9',
    content: `
### RP-Hub 2.0.7 · 二开 0.9.9

- 将内置 STA1N API 默认接口地址与「获取API」链接切换至 \`https://cdn.sta1n.cn\`，旧配置中的 \`https://sta1n.ai/v1\` 仍会自动识别并迁移，自定义中转站地址不受影响。
- 润色并重组 \`README.md\`，明确本仓库作为独立二开分支的定位、主要特性、备份方式（轻量 JSON / 完整 ZIP）、目录结构与发布流程。

#### 更新时间：2026/12/29
    `
});
