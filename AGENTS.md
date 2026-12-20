# RP-Hub 分支与发布规则

- 在 `momijineko/RP-Hub` 开发，`upstream` 只读。同步上游也走开发分支，不直接更新 `main`。
- 每次修复或开发先获取最新 `origin/develop`，从它新建独立分支。完成后向 `develop` 提 PR，默认草稿。不要把其他工作区未提交的改动带入 PR。
- PR 标题按 `fix:`、`feat:`、`feat!:` 等约定填写，正文的 `## 更新公告` 写面向用户的中文变更。合并后由 Actions 更新版本、签名打包并发布 `momijineko-vX.Y.Z-dev` 预发布。等待版本提交完成后再合并下一项。
- 仅在维护者确认稳定并明确要求发布时，才从同仓库 `develop` 向 `main` 提正式版 PR。正文汇总自上个正式版以来的变化。使用 merge commit 保留历史，不 squash 或 rebase。合并后自动发布 `momijineko-vX.Y.Z` 正式版，不再递增版本。
- 不直接推送 `develop` 或 `main`，不手工改写已有标签，不因开发版发布成功就自动合并正式版。
