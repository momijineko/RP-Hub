// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10230,
    forkVersion: '0.4.0',
    title: 'RP-Hub 2.0.6 · 二开 0.4.0',
    content: `
### RP-Hub 2.0.6 · 二开 0.4.0

- 角色卡支持多条开场白，可在聊天开始前切换，也可在编辑器和工坊中排序、预览并设置默认开场白。
- 角色卡旁新增快捷新建会话按钮，保留旧对话；点击卡片仍可继续上次会话。
- 支持在未启用助手时查看静态 HTML 便签，修复开场白重复发送给模型的问题。
- 酒馆助手可按需安装、全局开关并逐卡授权。增强模式支持从原仓库安装和检查更新，兼容性自检失败时保留原版，也可手动回退至上一版。
- 修复刷新、切换会话及导入聊天时可能丢失或混用记录的问题。

#### 更新时间：2026/12/21
    `
});
