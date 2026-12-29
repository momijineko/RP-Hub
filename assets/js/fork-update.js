// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10249,
    forkVersion: '0.10.0',
    title: 'RP-Hub 2.0.7 · 二开 0.10.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.10.0

- 移动端输入框阅读时自动收起：向上翻阅历史消息或点击消息区空白处时，底部输入框会平滑收起为单行输入框（隐藏 Token 统计条与工具栏），释放更多阅读视野。
- 自然展开与防误收保护：点击/聚焦单行输入框或滑回消息底部时自动以弹性动效展开；有未发送草稿、待发图片、卡片交互、键盘弹出或安科/快捷面板打开时不会自动收起；在底部点击外部收起后，会在下次重新滑到底部或点击输入框时再展开。
- 恢复移动端输入框半透明磨砂：仅对底部 \`.input-island\` 单独恢复轻量毛玻璃（\`blur(14px) saturate(140%)\`），兼顾通透阅读感与滚动性能（不支持 \`backdrop-filter\` 时自动回退为实色底）。
- 桌面端保持原有行为不变。

#### 更新时间：2026/12/29
    `
});
