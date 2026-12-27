// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10243,
    forkVersion: '0.9.4',
    title: 'RP-Hub 2.0.7 · 二开 0.9.4',
    content: `
### RP-Hub 2.0.7 · 二开 0.9.4

- 安卓 App 新增原生更新检查与系统通知栏提醒，后台会定期检查新版本并支持点击通知跳转下载页。
- 设置页新增「关于与更新」选项，可选择更新发布通道（正式版 / 包含开发版 / 关闭自动检查）和提示方式（弹窗+系统通知 / 仅弹窗 / 仅系统通知），并支持手动立即检查更新与通知权限引导。
- 优化版本检查稳定性，支持 \`dev\` 通道同时接收同版本及更高正式版升级提醒，并改进网络缓存与限流处理。

#### 更新时间：2026/12/27
    `
});
