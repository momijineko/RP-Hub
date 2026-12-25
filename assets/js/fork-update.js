// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10238,
    forkVersion: '0.8.0',
    title: 'RP-Hub 2.0.7 · 二开 0.8.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.8.0

- 新增 NovelAI 官方直连 生图预设：使用 NAI 官方 Key 直接请求 https://image.novelai.net/ai/generate-image（不经过第三方中转），支持 V3 / V4 / V4.5 请求结构与内置离线 ZIP 解压（优先对接共享 ZIP 模块并附严格资源上限与魔数校验），并限制为 bearer 鉴权。
- 新增 SD WebUI / Forge 生图驱动：支持本地或远程地址、none / bearer / api-key / basic 四种鉴权方式、模型/采样器拉取，选中模型自动映射到 override_settings.sd_model_checkpoint。
- 新增 ComfyUI 自定义工作流 生图驱动模块（assets/js/image-drivers/comfyui.js）：支持纯 JSON 工作流严格校验（拒绝脚本/getter 访问器/原型污染/非 JSON 值/超限输入）、常见节点自动识别与映射、异步 /prompt 提交与单次 /history/{id} 查询、同源鉴权 /view 下载。
- 设置页下拉选项改为读取服务商注册表，新增 SD WebUI 地址输入、换源清除旧凭据以及「可达（鉴权未验证）」状态提示。

#### 更新时间：2026/12/25
    `
});
