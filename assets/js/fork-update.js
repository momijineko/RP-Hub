// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10237,
    forkVersion: '0.7.0',
    title: 'RP-Hub 2.0.7 · 二开 0.7.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.7.0

- 新增 NovelAI 官方直连 生图预设：使用 NAI 官方 Key 直接请求 \\https://image.novelai.net/ai/generate-image\\（不经过第三方中转），支持 V3 / V4 / V4.5 请求结构与内置离线 ZIP 解压（优先对接共享 ZIP 模块并附严格资源上限与魔数校验）。
- 新增 SD WebUI / Forge 生图驱动：支持本地或远程地址、\\
- one\\ / \\earer\\ / \\pi-key\\ / \\asic\\ 四种鉴权方式、模型/采样器拉取，选中模型自动映射到 \\override_settings.sd_model_checkpoint\\。
- 设置页下拉选项改为读取服务商注册表，新增 SD WebUI 地址输入、换源清除旧凭据以及「可达（鉴权未验证）」状态提示。

#### 更新时间：2026/12/25
    `
});
