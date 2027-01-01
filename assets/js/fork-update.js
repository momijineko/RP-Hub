// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10259,
    forkVersion: '0.15.0',
    title: 'RP-Hub 2.0.7 · 二开 0.15.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.15.0

- 新增「两段式图生图精修」：GPT 生图完成后，可把首版图作为参考图交给所选生图服务商再做一次图生图编辑；支持设置精修服务商、触发条件（仅敏感标签 / 所有 GPT 生图）与补充编辑指令，精修失败会自动保留首版图。
- ComfyUI 生图新增「内置 Seedream 图生图」工作流模式：无需手动粘贴工作流 JSON，自动上传参考图并提交 ByteDanceSeedreamNodeV3 节点（支持 seedream 5.0 lite / pro 与尺寸预设）。
- ComfyUI 支持 Basic Auth 鉴权，并可在设置中填写 Comfy Org API Key 供云端 API 节点使用（仅保存在本机，不写入备份）。
- 本地/ZIP 备份会保留两段式精修开关与内置工作流的非敏感参数。

#### 更新时间：2027/01/02
    `
});
