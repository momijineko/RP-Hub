// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10237,
    forkVersion: '0.7.0',
    title: 'RP-Hub 2.0.7 · 二开 0.7.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.7.0

- 新增独立的 ComfyUI 自定义工作流 生图驱动模块（\\ssets/js/image-drivers/comfyui.js\\）：
- 支持纯 JSON API 格式工作流严格校验（拒绝脚本/getter 访问器/原型污染/非 JSON 值/超限输入）。
- 支持自动识别常见节点（\\CLIPTextEncode\\、\\EmptyLatentImage\\、\\KSampler\\、\\CheckpointLoaderSimple\\）并安全深拷贝应用正负面提示词、尺寸、种子与模型映射。
- 支持异步 \\/prompt\\ 提交、单次 \\/history/{id}\\ 查询、\\/view\\ 下载转 Blob（仅同源带认证头）、\\/system_stats\\ 探测与模型列表降级。
- 本 PR 仅交付独立驱动与单元测试，零共享文件改动，待后续合并时一行注册接入 UI。

#### 更新时间：2026/12/25
    `
});
