// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10262,
    forkVersion: '0.18.0',
    title: 'RP-Hub 2.0.7 · 二开 0.18.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.18.0

- 安卓版新增「设置 → 生图设置 → 高级选项 · Colab」。保留在线生图及原有配置，聊天和工坊可切换默认方式，手动生图和重绘可单独选择一次。
- 使用自己的 Google 账号和 Colab 计算单元。通过检查后，本机可记住账号。启动前可核对余额和费用，恢复账号不会自动申请 GPU。
- 自动模式优先申请 L4、A100，其余可用显卡按 Google 返回的顺序尝试，最后尝试 T4。手动模式只申请指定型号。
- Colab 自动下载并校验 Animagine XL 4.0，无需关联 Google Drive。可连续生图并保存 PNG 原图。空闲 10 分钟或会话满 40 分钟自动请求释放，也可随时手动停止。

#### 更新时间：2027/01/02
    `
});
