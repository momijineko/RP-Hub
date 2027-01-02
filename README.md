# RP-Hub（momijineko 二开版）

**简体中文** | [English](./README.en.md)

[![License: CC BY-NC 4.0](https://img.shields.io/badge/License-CC%20BY--NC%204.0-lightgrey.svg)](https://creativecommons.org/licenses/by-nc/4.0/)
[![Vue](https://img.shields.io/badge/Vue-3-4FC08D.svg?logo=vue.js)](https://vuejs.org/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-38B2AC?logo=tailwind-css&logoColor=white)](https://tailwindcss.com/)
[![DaisyUI](https://img.shields.io/badge/DaisyUI-5A0EF8?logo=daisyui&logoColor=white)](https://daisyui.com/)

> **一款以浏览器本地存储为主的角色扮演（Roleplay）对话与角色卡生成工具。**

[应用介绍](https://rphub.neko.ren/) · [隐私政策](https://rphub.neko.ren/privacy/) · [服务条款](https://rphub.neko.ren/terms/)

本仓库（[momijineko/RP-Hub](https://github.com/momijineko/RP-Hub)）是基于 [STA1N156/RP-Hub](https://github.com/STA1N156/RP-Hub) 的独立二开分支，目前独立演进与维护，版本号及发布流程均与上游解耦。已同步的上游基线与当前二开版本请以 [`package.json`](./package.json) 中的 `upstreamVersion` 和 `version` 为准。

**【免责与授权声明】**

本项目基于 **[CC BY-NC 4.0（知识共享-署名-非商业性使用 4.0 国际许可协议）](./LICENSE)** 开源。**明确禁止任何形式的商业化使用（包括但不限于：作为收费服务提供、打包在付费产品中售卖、在产品内植入广告盈利等）。** 任何使用者必须遵守该协议，尊重原作者及二开贡献者的署名权。对于违反协议的商业行为，保留追究法律责任的权利。

---

## 本分支主要特性

在保留上游核心角色扮演体验的基础上，本分支重点扩展并独立维护了以下能力：

- **独立会话与多开场白**：支持为同一角色卡创建、重命名、删除和切换多个会话，每个会话独立保存聊天记录、记忆与剧情分支。
- **模型快切、安科与回复建议**：支持按服务商搜索并快速切换聊天主模型；「安科与回复建议模型」共用独立配置；安科掷骰（`1D10`）玩法详见 [`docs/anko.md`](./docs/anko.md)。
- **酒馆助手与增强兼容环境（可选）**：内置轻量核心版及可选增强兼容包，支持静态 HTML 混排预览、授权隔离运行、按需开启 SillyTavern 兼容层、从原仓库检查更新与回退，以及移动端底部「酒馆助手」统一折叠栏。详见 [`scripts/tavern-helper/README.md`](./scripts/tavern-helper/README.md)。
- **多后端生图与素材管理**：扩展多种生图驱动（NovelAI、SD WebUI、ComfyUI、OpenAI Images、AIHubMix 等），并支持图片资产与 ZIP 打包处理。
- **移动端打包与原生更新**：通过 `mobile/`（Capacitor）打包签名 Android APK / iOS 工程，并内置原生更新插件（`rphub-updater`），支持更新通道与提示方式设置。
- **本地完整备份与小说导入**：支持未加密 JSON 本地导出/导入（角色卡、全部会话与分支、记忆及可选个人配置）；提供小说导入工具。
- **独立版本与更新提醒**：直接查询 `momijineko/RP-Hub` 的 GitHub Releases，与上游版本和更新提示完全独立。

---

## 快速开始 (Quick Start)

### 1. 下载与运行

- **网页 / 离线版**：下载并解压发行包后，直接双击根目录 `index.html` 在浏览器中打开（请勿在压缩包预览器中直接运行）。
- **Android 移动端**：从 [Releases](https://github.com/momijineko/RP-Hub/releases) 下载带签名的 APK 安装即可。

### 2. 初始化设置

1. 从导航打开**设置**，选择服务商，或使用“自定义”连接。
2. 填写 API 地址和密钥，选择对话模型。接口需要兼容 Chat Completions；地址可填写服务根地址或以 `/v1` 结尾，不要直接填写 `/chat/completions`。
3. 到**角色卡管理**导入 JSON / PNG，或新建角色卡。角色卡工坊也可生成、修改、导出并一键导入游玩。
4. 按需配置总结模型、向量模型、生图驱动和 Tavily Key。未使用的功能无需配置。

> **提示**：浏览器直连接口时，服务端必须允许当前页面发起跨域请求（CORS）。网页能打开、密钥有效，并不代表接口一定允许浏览器直连。

### 3. 模型切换与会话管理

- 在「设置」中配置好各服务商后，可在聊天「快捷面板 → 聊天主模型」按服务商搜索并切换模型。切换仅作用于聊天主模型，不影响记忆总结、向量和变量分析连接。旧版设置优先沿用已选模型，缺失时依次读取旧版槽位中的第一个非空值。
- 「安科与回复建议模型」共用一套服务商、模型和推理强度。默认跟随聊天主模型，但推理强度独立且默认关闭（`reasoning_effort: "none"`）；「按结果续写」仍由聊天主模型完成。
- 从角色卡或聊天输入工具栏打开**会话管理**，可新建和切换会话。原有聊天与分支保留在主会话中，新会话从角色卡开场白开始。

---

## 记忆、工具与兼容模式

### 记忆系统

- **基础模式**：总结模型为每轮对话生成记忆。超过“保留最近楼层”后，发送上下文时以对应总结替代较早的 AI 正文，不删除原聊天。
- **增强模式**：与基础模式共用这些总结，再将“用户原输入 + 对应总结”生成向量坐标。按最新输入召回相似度不低于 **48%** 的记忆，最多 **10 条**，按原时间顺序附在最新用户消息后，仅用于本次请求。
- **二次压缩**：最近 **25 轮**保留逐轮总结，更早的历史按每 **5 个轮次**分组压缩。确认没有正文的空轮可以跳过；有正文但总结失败的轮次需要补齐。压缩后的记忆仍保存原始逐轮总结，增强召回使用的是逐轮总结，而不是整组压缩结果。
- **补录**：弹窗按需显示逐轮总结、向量坐标、二次压缩的进度与预计时间。增强模式补录需要选好向量模型；更换向量模型后应重新补录坐标。后台补录会等待当前回复结束再继续处理。

> “楼层”和“轮次”不是一个单位：普通的一次用户输入加一次 AI 回复通常是两层、一轮。旧版向量模式设置会迁移为增强模式，但旧正文分片不会直接变成新版向量记忆，也不再被使用。

### 工具

- **关键词检索**：检索当前对话历史中的原文片段，不联网。
- **联网搜索**：调用 Tavily 搜索或读取网页，需要单独填写 Tavily API Key。
- **随机生成**：模型给出上下限后，由程序生成包含两端的随机整数；或提供候选名称，由程序等概率抽取一项。用户指定的范围或选项会沿用，重复名称只计一次。

调用方式支持“自适应”和“强制”，模型与 API 均需支持 `tools` / `tool_choice`。检索条数设置不改变增强记忆固定最多 10 条的召回规则。

### Gemini 抗截断

主对话中的 Gemini 抗截断通过 `output_reply` 工具提交正文，并非无限续写或扩大模型输出上限。没有工具正文但有普通正文时，会显示普通正文；仅当响应完全没有正文、思考和工具调用时才自动重试，最多共 **3 次请求**。不支持工具的接口仍可能失败。

角色卡工坊的“兼容模式重试”同样使用工具提交内容，而不是切换为非流式请求。

---

## 备份、更新与发布

### 数据备份与转移

在「设置 → 备份与转移 → 本地导出」中，可将角色卡、所有会话与分支、聊天记录、总结记忆以及个人配置导出为未加密的备份文件，支持两种格式：

- **轻量 JSON 备份**：不含本地图片，体积小、导出快。
- **完整 ZIP 备份**：同时打包本地图片资源，导入时会写入本地图片库并跳过已存在的图片。

导入前会预览数量，已有角色会另存为副本。默认保留本机配置，可按需勾选恢复个人资料、预设、世界书、正则、全局模板及偏好；聊天接口配置与 API 密钥始终留在本机（生图服务商的非密钥配置可随备份导出）。

- 「新建云备份」在二开版中暂不可用。
- 「导入原版备份」支持使用原版 16 位密钥读取有效期内的角色卡、聊天及分支，不会覆盖本机模型设置。`index.html` 中的 `rphub-update-api` 仅用于读取旧备份，留空不影响本地导入导出。

### 更新检查

- **网页版**：直接查询 `momijineko/RP-Hub` 的最新 GitHub Release，仅比较 `momijineko-v` 标签中的二开版本号。页面可见时每 30 分钟检查一次，查询失败不影响聊天。将 `index.html` 中 `rphub-update-check` 的 `content` 留空即可关闭检查。
- **移动版（Android）**：内置原生更新插件（`rphub-updater`），支持更新检查与提示方式设置，可区分稳定版与开发版通道。

### 分支、版本与发布流程

- **独立版本号**：二开版使用独立 SemVer（修复递增 patch，新增功能递增 minor，破坏性变更递增 major）。[`package.json`](./package.json) 中 `version` 记录二开版本，`upstreamVersion` 记录已同步的上游基线。公告与 Release 标题展示为 `RP-Hub <upstreamVersion> · 二开 <version>`，Git 标签使用 `momijineko-v<version>`。
- **开发版（`develop`）**：日常修复与功能开发均从最新 `develop` 新建分支并提 PR。合并后自动签名打包并发布 `momijineko-vX.Y.Z-dev`（Pre-release），不触发正式版更新提示。
- **正式版（`main`）**：经维护者验证稳定后，由 `develop` 向 `main` 提 PR 汇总变更。合并内容须与对应开发版一致，合并后自动发布不带 `-dev` 的同版本正式版（`momijineko-vX.Y.Z`）并设为 Latest，不再递增版本号。

---

## 目录结构 (Directory Structure)

```text
RP-Hub/
├── index.html                     # 主界面与脚本加载入口
├── character/                     # 角色卡生成工坊
│   └── index.html
├── novel/                         # 小说生成与编辑
│   └── index.html
├── assets/
│   ├── css/
│   │   ├── styles.css             # 主页面样式
│   │   └── theme.css              # 共用设计变量（配色、阴影、动效，含暗色）
│   ├── js/
│   │   ├── app.js                 # 主业务入口与页面状态
│   │   ├── ui-components.js       # 导航、选择器、弹窗与页面组件
│   │   ├── core-utils.js          # 通用工具、角色卡处理与基础配置
│   │   ├── api-utils.js           # HTTP、流式解析、工具调用与空回重试
│   │   ├── data-services.js       # 存储、记忆、上下文、分支与 UI 状态
│   │   ├── runtime-services.js    # 消息渲染与用量统计
│   │   ├── built-in-content.js    # 默认预设、模式提示词、画师串与原版公告
│   │   ├── fork-update.js         # 二开版本与中文更新公告
│   │   ├── update-check.js        # 独立 Release 版本检查
│   │   ├── greetings.js           # 多开场白支持
│   │   ├── anko.js                # 安科 / 掷骰决定剧情
│   │   ├── reply-assist.js        # 回复建议
│   │   ├── novel-import.js        # 小说导入
│   │   ├── local-backup.js        # 本地 JSON 完整备份与恢复
│   │   ├── cloud-backup.js        # 原版旧云备份读取兼容
│   │   ├── image-*.js / image-drivers/ # 多后端生图驱动、资产与 ZIP 管理
│   │   ├── tavern-*.js            # 酒馆助手核心、模板、包管理与兼容层
│   │   ├── tailwind-theme.js      # 共用 Tailwind 配置
│   │   └── theme.js               # 主题保存与内嵌页面同步
│   └── tavern-helper/             # 酒馆助手内置资源、增强包与第三方声明
├── docs/                          # 功能说明文档（如安科说明与离线试玩）
├── mobile/                        # Capacitor 移动端工程、构建脚本与原生更新插件
├── presence-server/               # 可选云端备份服务及旧版更新接口
│   └── README.md                  # 部署方式、环境变量和接口
├── scripts/                       # 自动化测试、发布脚本与酒馆助手构建工具
│   └── tavern-helper/README.md    # 酒馆助手与增强兼容包详细说明
├── package.json                   # 二开版本与上游基线记录
├── LICENSE
├── README.en.md                   # 英文说明
└── README.md                      # 中文说明（默认）
```

---

## 致谢与许可协议 (License)

本仓库由 [momijineko/RP-Hub](https://github.com/momijineko/RP-Hub) 基于 [STA1N156/RP-Hub](https://github.com/STA1N156/RP-Hub) 修改并独立维护，主要改动包括独立会话与多开场白、移动端打包与原生更新、本地完整备份、多后端生图驱动、安科与回复建议、独立版本发布机制，以及可选的酒馆助手兼容环境。

- 原项目及其改写部分适用 **CC BY-NC 4.0** 协议。
- 第三方组件保留各自许可。可选的「设置 → 酒馆助手 → 增强兼容环境」支持从 [JS-Slash-Runner 原仓库](https://github.com/N0VI028/JS-Slash-Runner) 安装和检查更新（也可离线安装），新版本在隔离环境通过自检后才切换并保留上一版供回退；轻量核心和 RP-Hub 兼容层随应用更新，不包含 SillyTavern 运行程序。酒馆助手与 StageDog 工具采用 PolyForm Noncommercial 1.0.0。详见[第三方声明](./assets/tavern-helper/ENHANCED-NOTICES.txt)和[兼容范围与授权风险](./scripts/tavern-helper/README.md)。

**[Creative Commons Attribution-NonCommercial 4.0 International (CC BY-NC 4.0)](https://creativecommons.org/licenses/by-nc/4.0/deed.zh-hans)**

* **您可以**：自由地共享（在任何媒介以任何形式复制、发行本作品）与演绎（修改、转换或以本作品为基础进行创作）。
* **您必须**：
  * **署名 (Attribution)**：给出适当的署名，提供指向本许可协议的链接，同时标明是否对原始作品作了修改。
  * **非商业性使用 (NonCommercial)**：**您不得将本作品或演绎作品用于任何商业目的。** 禁止任何形式的售卖、付费订阅集成或利用本项目进行广告牟利。
* 若要获取本项目的商业授权，请直接联系项目原作者。

详细许可条款请参见根目录下的 [`LICENSE`](./LICENSE) 文件。
