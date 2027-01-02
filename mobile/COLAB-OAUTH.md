# RP-Hub 安卓版的 Google 授权与公开分发

通过 GitHub Releases 分发 APK 可以使用 Google 原生授权，无需把 APK 上架 Google Play。手机需要可用的 Google Play 服务。**发布 APK、开放 OAuth 受众和通过 Google 审核是三个独立步骤。**

## 先确定哪个项目负责正式包

在 [Google Auth Platform 的客户端页面](https://console.cloud.google.com/auth/clients)核对当前项目、客户端类型、包名和签名证书 SHA-1。RP-Hub 的发布包名是 `com.momijineko.rphub`。从 GitHub 下载的开发版和正式版使用同一个包名和签名，两者共用一个 Android 身份。Google 无法按 GitHub 的预发布标记区分它们。

- 登记的是证书的公开指纹。签名密钥库和密码留在发布流程中。用户不需要填写项目 ID、配置密钥或授予项目角色。
- [同一个包名和 SHA-1 的组合全局唯一](https://support.google.com/firebase/answer/6401008?hl=zh-Hans)。已有正式包客户端时，应先核对所在项目，避免删除或重复登记造成登录中断。
- [Google 的 OAuth 政策](https://developers.google.com/identity/protocols/oauth2/policies)要求测试与生产环境使用独立项目。生产项目只放面向最终用户的客户端。开发测试使用独立的应用身份和项目。项目中的自检客户端、其他应用及其用户会受同一受众设置影响，切换前逐一核对。
- 生产项目需启用 [Colab API](https://console.cloud.google.com/apis/library/colaboratory.googleapis.com)。本功能不申请 Google Drive 权限，无需为生图启用 Drive。

## 从内测到公开授权

1. 打开[受众](https://console.cloud.google.com/auth/audience)。面向任意 Google 用户时选择「外部」。处于「测试中」时，使用测试名单验证流程。上限为 100 名测试用户，包含 Colab 权限的同意授权在 7 天后到期。[受众规则](https://support.google.com/cloud/answer/15549945?hl=zh-Hans)
2. 打开[品牌信息](https://console.cloud.google.com/auth/branding)。使用与实际应用一致的名称，填写有效的用户支持和开发者联系邮箱。准备可公开访问的应用主页、隐私政策、服务条款及自己可验证的域名。主页介绍实际功能并链接隐私政策和服务条款。Google 的[品牌验证说明](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification)列出了要求。GitHub Release 的下载链接不能替代域名所有权验证。
3. 打开[数据访问权限](https://console.cloud.google.com/auth/scopes)，按下表核对应用实际请求的权限，以及控制台对每项权限的分类。只申请当前功能需要的权限。若控制台未列出 Colab 权限，请确认项目和 API 的启用状态，再查看验证中心的要求。
4. 确认生产项目内的客户端都适合对外开放后，在「受众」点击「发布应用」，核对状态为「正式版 / In production」。这个开关作用于整个项目。再打开[验证中心](https://console.cloud.google.com/auth/verification)，按提示提交所需的品牌、权限或其他审核材料。若需演示视频，应展示真实的授权页面、选择 GPU、确认计费、生图、释放和移除本机账号记录，遮住测试账号的无关个人信息。
5. 确认所需验证已通过，再用一个没有项目角色且不在测试名单里的普通 Google 账号，在签名发布包上验收。先验证选账号、余额与机型列表，取消后重启验证静默恢复。确认允许消耗计算单元后，再申请 GPU、连续生成两张图并释放。最后撤销授权，确认应用需要重新同意且不会自动启动 GPU。

正式状态取消测试名单和 7 天测试期限。若申请了需要验证的敏感或受限权限，在通过验证前仍可能出现[未验证应用警告和用户人数限制](https://support.google.com/cloud/answer/7454865?hl=zh-Hans)。即使完成验证，仍受 Google 账号策略、[项目和用户请求配额](https://developers.google.com/colab/api/reference/rest/v1beta/runtimes/create)、可用机型、库存、[Colab 使用规则](https://research.google.com/colaboratory/faq.html)及个人计算单元余额限制。不要给普通用户添加项目 IAM 角色来代替授权验证。

## 权限用途

| 权限 | 用途 |
| --- | --- |
| `openid` | 读取稳定账号标识，核对恢复的账号和待释放实例的所有者。 |
| `https://www.googleapis.com/auth/userinfo.email` | 在原生确认框显示所选账号，帮助用户核对费用归属。下次通过 Google Play 服务定位用户上次选择的账号。 |
| `https://www.googleapis.com/auth/colaboratory` | 查看账号可用机型、计算单元及已有运行时，创建临时 GPU 实例，执行内置模型的下载、校验、加载与推理程序，取回图片并删除本应用创建的实例。[创建](https://developers.google.com/colab/api/reference/rest/v1beta/runtimes/create)和[删除](https://developers.google.com/colab/api/reference/rest/v1beta/runtimes/delete)均需要完整权限。 |

## 数据处理与撤销

以下内容可用于编写本功能的隐私说明。公开发布时，维护者还需结合实际部署、其他功能和联系渠道提供完整的应用隐私政策，遵守 [Google API 服务用户数据政策](https://developers.google.com/terms/api-services-user-data-policy)。

- 账号通过 Google Play 服务授权。RP-Hub 在原生进程内使用短期令牌，不请求离线刷新令牌。通过检查后，应用使用 Android Keystore 管理的密钥加密保存邮箱和账号标识摘要，用于下次静默恢复。恢复账号不会启动 GPU。系统要求重新同意时，由用户主动触发授权。
- RP-Hub 在实际申请前另存实例的随机名称、账号标识摘要、机型、创建时间、操作标识和分配状态，以便中断后核对和释放。确认释放或确认未创建后删除该记录。账号和实例记录均排除在 Android 备份及应用导出之外。
- 生图参数和提示词直接发往用户的 Colab 实例。模型从 Hugging Face 下载到临时实例，必要时从 Python 软件包源安装依赖。RP-Hub 不向这些下载源发送 Google 授权令牌或提示词。手机接收 PNG。聊天图片保存在本机，角色头像随角色卡保存，用户另行发起的备份、导出或分享可能包含这些内容。
- 每位用户使用自己账号的计算单元。切换为在线生图后，已启动的 GPU 仍可能计费。应先点「停止并释放」，等待确认。若未确认，使用原账号重试，或在 [Colab](https://colab.research.google.com/) 的「管理会话」中核实。先确认释放再清除应用数据或卸载。
- 会话结束后，「忘记账号」会删除本机的账号记录，不删除已生成的图片。要撤销 Google 授权，请打开 [Google 账号的第三方连接](https://myaccount.google.com/connections)，选中对应应用并移除访问权限。撤销授权不会主动释放 GPU。
