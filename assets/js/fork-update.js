// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10236,
    forkVersion: '0.6.0',
    title: 'RP-Hub 2.0.7 · 二开 0.6.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.6.0

- 生图设置升级为多服务商模式：默认保留 STA1N NAI（原有接口、余额查询、画风、V5 风格过滤、自动生图与历史记录 100% 兼容）。
- 新增内置预设 STA1N.AI（OpenAI Images 兼容协议）与 AIHubMix（默认统一生图接口 \\/ai/v1/images/generations\\，支持切换旧版 \\/v1/images/generations\\，并支持 \\
- egative_prompt\\、\\seed\\、\\spect_ratio\\ 等扩展参数）。
- 新增 自定义（Custom） 多实例中转站配置：可自行选择协议类型、Base URL、鉴权方式、模型 ID 与可选端点覆盖；修改域名时自动停用旧密钥，避免密钥误发往新站点。
- 生图密钥独立保存在本机，不进入普通设置、角色卡、聊天记录或导出文件；角色卡工坊改用受控同源消息发起生图，不再传递明文密钥或带 token 的头像 URL。
- 原版「导入云端备份」功能保持不变；旧版 JSON 备份导入会自动映射偏好到 STA1N NAI 且不覆盖本机密钥；导入来源不匹配的自定义中转站会自动分配无密钥新实例。

#### 更新时间：2026/12/25
    `
});
