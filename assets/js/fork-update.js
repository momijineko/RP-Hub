// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10235,
    forkVersion: '0.5.1',
    title: 'RP-Hub 2.0.7 · 二开 0.5.1',
    content: `
### RP-Hub 2.0.7 · 二开 0.5.1

- 修复酒馆助手角色卡开启自动生图后，回复中不显示生成进度、图片和重绘按钮的问题。
- 聊天气泡现在可以混排 Markdown 和静态 HTML，支持彩色便签、折叠区和表格，后续回复也能正常显示。
- 修复助手面板收起部分正文后历史图片错位、重绘失效的问题。关闭自动生图后，已保存的图片仍可查看。

#### 更新时间：2026/12/21
    `
});
