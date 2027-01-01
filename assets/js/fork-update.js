// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10259,
    forkVersion: '0.15.0',
    title: 'RP-Hub 2.0.7 · 二开 0.15.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.15.0

- 新增「两段式图生图精修」：任意服务商生成首版图后，可把首版图作为参考图交给所选服务商再生成一次；精修服务商与精修模型均可独立配置，触发条件可选「仅敏感标签」或「所有生图」，精修失败自动保留首版图。
- ComfyUI 生图新增可选的「内置 Seedream 图生图」工作流模式：无需手动粘贴工作流 JSON，自动上传参考图并提交 ByteDanceSeedreamNodeV3 节点（支持 lite / pro 与尺寸预设）。
- ComfyUI 支持 Basic Auth 鉴权，并可在设置中填写 Comfy Org API Key 供云端 API 节点使用（仅保存在本机，不写入备份）。
- 本地/ZIP 备份会保留两段式精修开关与内置工作流的非敏感参数。

#### 更新时间：2027/01/02
    `
});
