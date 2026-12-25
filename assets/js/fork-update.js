// Keep the bundled upstream notice before installing the fork release metadata.
window.RPHubUpstreamUpdate = window.RPHubLatestUpdate;

window.RPHubLatestUpdate = Object.freeze({
    id: 10237,
    forkVersion: '0.7.0',
    title: 'RP-Hub 2.0.7 · 二开 0.7.0',
    content: `
### RP-Hub 2.0.7 · 二开 0.7.0

- 新增 完整备份（ZIP，含本地图片） 导出与导入：内置零依赖纯 JS ZIP 读写工具，将聊天记录、角色卡与本地生成图片打包为一个 ZIP 文件，换设备恢复时不再丢失仅本地存储的图片。
- 备份导入增强安全校验：严格核对图片清单、文件魔数（PNG/JPEG/WebP/GIF）、大小与 SHA-256 校验和；同 ID 内容冲突自动分配新 ID 并重写引用；事务失败自动回滚已写入图片；原版云端备份导入完全不受影响。
- 生图设置底部新增 图片缓存管理：展示已存图片数量、占用空间与未引用数量，支持安全清理未引用图片（与生图/保存/恢复互斥，删除前二次复核全部角色、会话与剧情分支引用）。

#### 更新时间：2026/12/25
    `
});
