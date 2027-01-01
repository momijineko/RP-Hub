// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10260,
    forkVersion: '0.16.0',
    title: 'RP-Hub 2.0.7 · 二开 0.16.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.16.0

- 「两段式图生图精修」表单改为按开关和选择渐进展开：关闭开关时只显示开关本身，开启后再显示「首版服务商（底图）」和「精修服务商（改图）」。
- 支持在两段式精修区域直接选择前后两段的服务商（精修下拉框不再因未提前配置而只剩「未选择」）。
- 选择 ComfyUI 作为精修服务商时，可在同一处直接切换工作流模式并配置内置 Seedream 参数与 Comfy Org API Key（无需切走首版服务商）；选到暂不支持图生图的服务商时隐藏无关字段并显示提示。

#### 更新时间：2027/01/02
    `
});
