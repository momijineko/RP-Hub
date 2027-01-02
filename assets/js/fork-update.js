// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10260,
    forkVersion: '0.16.0',
    title: 'RP-Hub 2.0.7 · 二开 0.16.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.16.0

- 「两段式图生图精修」表单改为按开关和选择渐进展开：关闭开关时只显示开关本身，不再铺开所有选项。
- 首版底图沿用上方当前已选的生图服务商与模型（不限定 GPT）；开启精修后，直接从已有服务商中选择第二段精修服务商，并复用该服务商在上方配置好的连接与参数，不再在精修区重复内嵌 ComfyUI / Seedream 自部署字段。
- 选到暂不支持图生图的服务商时隐藏无关字段并给出提示；运行时继续保留能力守卫，防止普通文生图误覆盖底图。

#### 更新时间：2027/01/02
    `
});
