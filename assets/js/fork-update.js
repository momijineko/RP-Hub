// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10234,
    forkVersion: '0.5.0',
    title: 'RP-Hub 2.0.7 · 二开 0.5.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.5.0

- 聊天和角色工坊可以按服务商搜索、切换模型，不再受三个槽位限制。新回复会标注使用的服务商和模型。
- 安科出题和回复建议共用一套模型设置，默认跟随聊天主模型，推理强度默认关闭。按结果续写仍使用聊天主模型。
- 安科骰子按钮默认隐藏，可在高级设置中开启。已有掷骰记录仍可查看。
- 导入或打开需要酒馆助手的角色卡时，聊天页提供安装、启用和单卡授权入口。来源与许可可在页内查看并关闭。
- 酒馆助手卡的聊天气泡支持 Markdown 和静态 HTML 开场白混排。
- 修复部分聊天气泡和回复建议无法显示、默认设置下导出备份失败，以及聊天导出影响当前会话世界书的问题。

#### 更新时间：2026/12/21
    `
});
