// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10257,
    forkVersion: '0.14.0',
    title: 'RP-Hub 2.0.7 · 二开 0.14.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.14.0

- 新增「拦截后降级重写重试」开关（位于 GPT 生图提示词优化设置中，默认开启，仅 GPT 生图模型生效）。
- 当生图请求因内容审核/策略被拦截时，不再直接报错或原词重发，而是将上一轮被拒提示词与拦截原因交给所选聊天模型，按 3 级强度逐级降级重写并重试（轻度柔化 → 拉远镜头/氛围切换 → 安全保底）。
- 鉴权失败（401/403）、限流（429）、网络异常、用户取消等非审核拦截错误不会触发重写循环。
- 卡片进度条新增「被审核拦截，降级重写 (n/3)…」状态提示，且本地/ZIP 备份会保留该开关配置。

#### 更新时间：2027/01/01
    `
});
