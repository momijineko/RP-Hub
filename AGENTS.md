# RP-Hub 分支与发布规则

- 在 `momijineko/RP-Hub` 开发，`upstream` 只读。同步上游也走开发分支，不直接更新 `main`。
- 每次修复或开发先获取最新 `origin/develop`，从它新建独立分支。完成后向 `develop` 提 PR，默认草稿。不要把其他工作区未提交的改动带入 PR。
- PR 标题按 `fix:`、`feat:`、`feat!:` 等约定填写，正文的 `## 更新公告` 写面向用户的中文变更。等待草稿的 Actions 版本提交，拉取最新提交后再继续修改。合并后自动签名打包并发布 `momijineko-vX.Y.Z-dev` 预发布。跟踪发布结果，确认成功后再合并下一项。
- 仅在维护者确认稳定并明确要求发布时，才从同仓库 `develop` 向 `main` 提正式版 PR。正文汇总自上个正式版以来的变化。使用 merge commit 保留历史，不 squash 或 rebase。合并后自动发布 `momijineko-vX.Y.Z` 正式版，不再递增版本。
- 不直接推送 `develop` 或 `main`，不手工改写已有标签，不因开发版发布成功就自动合并正式版。

## 合并前必须检查

1. 收到合并指令也不能跳过审查。先将草稿标记为 Ready for review，确认 Codex 和其他已请求的机器人已开始审查。
2. 等待最新 HEAD 的所有适用 CI 和审查完成。必须核对 Codex Review Summary 的提交 SHA、完成状态和未解决意见，不能只看 build 绿灯、评论出现或 GitHub 显示可合并。
3. 逐条处理意见并解决讨论。提交变更后等新一轮检查；未自动触发时评论 `@codex review` 并重跑 `codex-review`。超时、机器人缺席、仍有问题或请求更改时停止合并并报告。
4. 合并前再次核对 PR、目标分支、检查结果和最新 SHA。使用 `gh pr merge --merge --match-head-commit <已审查的完整 SHA>`，禁止管理员绕过。合并后核对发布任务和产物。
