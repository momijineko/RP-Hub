// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10245,
    forkVersion: '0.9.6',
    title: 'RP-Hub 2.0.7 · 二开 0.9.6',
    content: `
### RP-Hub 2.0.7 · 二开 0.9.6

- 优化移动端聊天顶部状态栏与标题栏之间的间距，同时补全横屏挖孔屏的左右安全区适配，并避免酒馆助手提示条与顶部标题栏重叠。
- 修复安卓 App 右上角全屏按钮只隐藏菜单图标、未真正隐藏系统状态栏和导航栏的问题，改用 Capacitor 原生 \`SystemBars\` 实现沉浸式全屏，并防止全屏切换竞态和退出失败时的状态异常。
- 将最新一轮助手回复的建议选项（“帮我回复”选项）移至酒馆助手自定义 HTML 面板下方，避免被较长的 HTML 状态栏顶出可视区域；若生成失败或中止且已有新的用户消息，旧回合的建议仍保留在原消息下方。
- 为酒馆助手自定义 HTML 面板新增统一的「收起面板 / 展开面板」折叠开关（仅在面板有可见内容时显示，折叠时保留 \`iframe\` 内部状态不被销毁）。

#### 更新时间：2026/12/27
    `
});
