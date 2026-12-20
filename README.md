# Roleplay Hub

**简体中文** | [English](./README.en.md)

[![License: CC BY-NC 4.0](https://img.shields.io/badge/License-CC%20BY--NC%204.0-lightgrey.svg)](https://creativecommons.org/licenses/by-nc/4.0/)
[![Vue](https://img.shields.io/badge/Vue-3-4FC08D.svg?logo=vue.js)](https://vuejs.org/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-38B2AC?logo=tailwind-css&logoColor=white)](https://tailwindcss.com/)
[![DaisyUI](https://img.shields.io/badge/DaisyUI-5A0EF8?logo=daisyui&logoColor=white)](https://daisyui.com/)

> **一款以浏览器本地存储为主的角色扮演（Roleplay）对话和角色卡生成工具。**

**【免责与授权声明】**  
本项目基于 **[CC BY-NC 4.0（知识共享-署名-非商业性使用 4.0 国际许可协议）](./LICENSE)** 开源。**明确禁止任何形式的商业化使用（包括但不限于：作为收费服务提供、打包在付费产品中售卖、在产品内植入广告盈利等）。** 任何使用者必须遵守该协议，尊重原作者的署名权。对于违反协议的商业行为，保留追究法律责任的权利。

---

## 快速开始 (Quick Start)

### 1. 下载与运行

下载并解压后，直接双击 `index.html` 打开即可。

### 2. 初始化设置

1. 从导航打开**设置**，选择服务商，或使用唯一的“自定义”连接。
2. 填写 API 地址和密钥，选择对话模型。接口需要兼容 Chat Completions；地址可填写服务根地址或以 `/v1` 结尾，不要直接填写 `/chat/completions`。
3. 到**角色卡管理**导入 JSON / PNG，或新建角色卡。角色卡工坊也可生成、修改、导出并一键导入游玩。
4. 按需配置总结模型、向量模型、生图密钥和 Tavily Key。未使用的功能无需配置。

在「设置」中分别配置各服务商的连接后，可从聊天「快捷面板 → 聊天主模型」按服务商搜索、切换模型。选中模型后才生效，不改变记忆总结、向量和变量分析的连接。原版的本机设置优先沿用已选模型，缺失时依次读取旧版三个槽位中的第一个非空值。

「安科与回复建议模型」共用一套服务商、模型和推理强度。默认跟随聊天主模型，但推理强度独立，默认关闭（`reasoning_effort: "none"`）。「按结果续写」仍由聊天主模型完成。原版云备份只迁移角色卡、对话和剧情分支，不会覆盖本机模型设置。

接口必须允许浏览器所在网页发起请求（CORS）。网页能打开、密钥有效，并不代表接口一定允许浏览器直连。

从角色卡或聊天输入工具栏打开**会话管理**，可以新建和切换会话。原有聊天和分支保存在主会话中。新会话从角色卡开场白开始，可重命名或删除。每个会话独立保存聊天、记忆和**剧情分支**。

## 记忆、工具与兼容模式

### 记忆系统

- **基础模式**：总结模型为每轮对话生成记忆。超过“保留最近楼层”后，发送上下文时以对应总结替代较早的 AI 正文，不删除原聊天。
- **增强模式**：与基础模式共用这些总结，再将“用户原输入 + 对应总结”生成向量坐标。按最新输入召回相似度不低于 **48%** 的记忆，最多 **10 条**，按原时间顺序附在最新用户消息后，仅用于本次请求。
- **二次压缩**：最近 **25 轮**保留逐轮总结，更早的历史按每 **5 个轮次**分组压缩。确认没有正文的空轮可以跳过；有正文但总结失败的轮次需要补齐。压缩后的记忆仍保存原始逐轮总结，增强召回使用的是逐轮总结，而不是整组压缩结果。
- **补录**：弹窗按需显示逐轮总结、向量坐标、二次压缩的进度与预计时间。增强模式补录需要选好向量模型；更换向量模型后应重新补录坐标。后台补录会等待当前回复结束再继续处理。

“楼层”和“轮次”不是一个单位：普通的一次用户输入加一次 AI 回复通常是两层、一轮。旧版向量模式设置会迁移为增强模式，但旧正文分片不会直接变成新版向量记忆，也不再被使用。

### 工具

- **关键词检索**：查当前对话历史中的原文片段，不是联网搜索。
- **联网搜索**：调用 Tavily 搜索或读取网页，需要单独填写 Tavily API Key。
- **随机生成**：模型给出上下限，程序生成包含两端的随机整数；也可提供物品、位置等候选名称，由程序等概率抽取一项。用户指定的范围或选项会沿用，重复名称只计一次。

调用方式有“自适应”和“强制”，模型与 API 均需支持 `tools` / `tool_choice`。检索条数设置不改变增强记忆固定最多 10 条的召回规则。

### Gemini 抗截断

主对话中的 Gemini 抗截断通过 `output_reply` 工具提交正文，不是无限续写或扩大模型输出上限。没有工具正文但有普通正文时，会显示普通正文；只有完全没有正文、思考和工具调用的空响应才自动重试，最多共 **3 次请求**。不支持工具的接口仍可能失败。

角色卡工坊的“兼容模式重试”也使用工具提交内容，而不是切换成非流式请求。

---

## 目录结构 (Directory Structure)

```text
RP-Hub/
├── index.html                     # 主界面与脚本加载入口
├── character/                     # 角色卡生成工具
│   └── index.html
├── novel/                         # 小说生成与编辑
│   └── index.html
├── assets/
│   ├── css/
│   │   ├── styles.css             # 主页面样式
│   │   └── theme.css              # 三个页面共用的设计变量（配色、阴影、动效，含暗色）
│   └── js/
│       ├── built-in-content.js    # 默认预设、模式提示词、画师串与原版公告
│       ├── fork-update.js         # 二开版本与中文更新公告
│       ├── core-utils.js          # 通用工具、角色卡处理与基础配置
│       ├── api-utils.js           # HTTP、流式解析、工具调用与空回重试
│       ├── data-services.js       # 存储、记忆、上下文、分支与 UI 状态
│       ├── runtime-services.js    # 消息渲染与用量统计
│       ├── cloud-backup.js        # 备份与转移：角色卡和聊天上传到云端，凭密钥在其他设备恢复
│       ├── tailwind-theme.js      # 三个页面共用的 Tailwind 配置，颜色读取 theme.css 变量
│       ├── theme.js               # 主题保存与内嵌页面同步
│       ├── update-check.js        # 可选的远程版本检查
│       ├── ui-components.js       # 导航、选择器、弹窗与页面组件
│       └── app.js                 # 主业务入口与页面状态
├── presence-server/              # 可选云端备份服务及旧版更新接口
│   └── README.md                  # 部署方式、环境变量和接口
├── LICENSE
├── README.en.md                   # 英文说明
└── README.md                      # 中文说明（默认）
```

### 二开版本

开发和修复均从最新 `develop` 新建分支，完成后向 `develop` 提 PR。每次合并自动发布带签名 APK 的开发版（例如 `momijineko-v0.4.1-dev`），标记为 Pre-release，不触发正式版更新提示。

积累并验证稳定后，由维护者提交 `develop → main` 的 PR，汇总本次正式版改动。合并内容须与已发布的开发版相同。合并后自动发布同版本正式版（例如 `momijineko-v0.4.1`），设为 Latest。不会自动把开发版合入 `main`。

二开版本从 `0.0.0` 起步，使用独立的 SemVer。修复递增 patch，新增功能递增 minor，破坏性变更递增 major。`package.json` 的 `version` 保存二开版本，`upstreamVersion` 保存实际已同步的上游基线，同步上游时一并更新。公告和 Release 显示为 `RP-Hub 2.0.6 · 二开 0.2.0`，Git 标签使用 `momijineko-v0.2.0`。自动发布只比较二开标签，忽略原版标签。PR #1 对应二开 `0.1.0`，PR #2 合并后对应 `0.2.0`。

### 更新提醒与云端备份

网页直接查询 `momijineko/RP-Hub` 的最新 GitHub Release，只比较 `momijineko-v` 标签中的二开版本号。页面可见时每 30 分钟检查一次，发现新版可点击查看发布说明。查询失败不影响聊天。将 `index.html` 中 `rphub-update-check` 的 `content` 留空可关闭检查。

在「设置 → 备份与转移」中可将角色卡、所有会话和分支、聊天记录、总结记忆以及个人配置导出为未加密的 JSON 文件。导入前会显示数量，已有角色另存为副本。默认保留本机配置，可勾选恢复个人资料、预设、世界书、正则、全局模板及偏好。接口配置和 API 密钥留在本机。

「新建云备份」暂不可用。「导入原版备份」可用原版的 16 位密钥读取有效期内的角色卡、聊天及分支。`rphub-update-api` 仅用于读取旧备份，留空不影响本地导入导出。

---

## 协议与许可 (License)

本版本由 [momijineko/RP-Hub](https://github.com/momijineko/RP-Hub) 基于 [STA1N156 的 RP-Hub](https://github.com/STA1N156/RP-Hub) 修改，增加独立会话、多开场白、移动打包及可选的酒馆助手兼容环境。原项目及其改写部分适用以下许可，第三方组件保留各自许可。

「设置 → 酒馆助手 → 增强兼容环境」支持从 [JS-Slash-Runner 原仓库](https://github.com/N0VI028/JS-Slash-Runner) 安装和检查更新，也可离线安装。新版本在隔离环境通过自检后才切换，并保留上一版供回退。轻量核心和 RP-Hub 兼容层随应用更新，不包含 SillyTavern 运行程序。酒馆助手和 StageDog 工具使用 PolyForm Noncommercial 1.0.0。详见[第三方声明](./assets/tavern-helper/ENHANCED-NOTICES.txt)和[兼容范围与授权风险](./scripts/tavern-helper/README.md)。

**[Creative Commons Attribution-NonCommercial 4.0 International (CC BY-NC 4.0)](https://creativecommons.org/licenses/by-nc/4.0/deed.zh-hans)**

* **您可以**：自由地共享（在任何媒介以任何形式复制、发行本作品）与演绎（修改、转换或以本作品为基础进行创作）。
* **您必须**：
  * **署名 (Attribution)**：给出适当的署名，提供指向本许可协议的链接，同时标明是否对原始作品作了修改。
  * **非商业性使用 (NonCommercial)**：**您不得将本作品或演绎作品用于任何商业目的。** 禁止任何形式的售卖、付费订阅集成或利用本项目进行广告牟利。
* 若要获取本项目的商业授权，请直接联系项目原作者。

详细许可条款请参见根目录下的 [`LICENSE`](./LICENSE) 文件。
