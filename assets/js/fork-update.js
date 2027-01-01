// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10258,
    forkVersion: '0.14.1',
    title: 'RP-Hub 2.0.7 · 二开 0.14.1',
    content: `
### RP-Hub 2.0.7 · 二开 0.14.1

- 修复 Android 客户端中导出角色卡（JSON / PNG）、聊天记录（JSONL）及备份文件时实际未写入手机存储的问题，现会统一保存到系统 \`Download/RoleplayHub/\` 目录
- 导出完成后会在提示中显示实际保存路径，写入失败或权限被拒绝时不再误报成功

#### 更新时间：2027/01/01
    `
});
