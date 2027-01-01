<!-- wikiwiz-readme-source-sha256: dec6e32763c498bc691143e9a9d5c1da1f498830c40a4309f4ad9999fc3fed1d -->
# WikiWiz by Wizmodget

[English](README.md) | **简体中文** | [हिन्दी](README.hi.md) | [Español](README.es.md) | [Français](README.fr.md) | [العربية](README.ar.md) | [Deutsch](README.de.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Tiếng Việt](README.vi.md)

**面向编程智能体与编辑器的编译型 Git 组织记忆与按需拉取优先（Pull-First）AI 护栏。**

**本地 100% 免费 · 无付费档位（Paid Tier: None）· 无需账号 · 无云端同步 · 零遥测。**

WikiWiz 直接运行在你的编程宿主（coding harness）内部（原生生命周期钩子 + 零外网请求的轻量 stdio MCP 服务器），并在**完整体验（Full Experience）**宿主中提供原生嵌入式界面（主页概览、可视化 Markdown 编辑器、收件箱前后对比 Diff，以及系统流向图）；在 CLI 与智能体优先的宿主中则以**无界面模式（Headless）**运行（提供 MCP 工具与护栏，不含内置界面）。它将长期决策、规范、不变量与运行陷阱以纯 Markdown 形式保存（可与项目文件分开存放，也可保存在仓库内的 `wiki/` 目录中），编译为可随时重建的本地 SQLite 索引（`.wikiwiz/*.sqlite`），并在单一本地代码库中强制执行按需拉取优先的护栏规则。

### Token 开销与按需拉取优先架构

- **6 个标准按需拉取优先 MCP 工具**（`wikiwiz_search`、`node_read`、`graph_impact`、`wikiwiz_check`、`wikiwiz_capture`、`proposals_submit`），以及可选的 `wikiwiz_open` MCP App 启动工具（启用 `--ui-apps` 时共 `7` 个面向模型的工具；另有 `2` 个仅限应用内部使用的 UI RPC 桥接工具通过 `visibility: ["app"]` 隐藏）。
- **零批量预加载：** MCP 首轮导图 `<= 250` tokens（在 DSH 中 `<= 350` tokens），单次检索结果约 ~100 tokens，支持按层级读取（`L0` 约 ~30 tokens、`L1` 约 ~200 tokens），按需再加载完整 `L2` Markdown 正文。

### 原生支持 10 种语言知识库

WikiWiz 原生支持使用**英语、简体中文（`zh-CN`）、印地语（`hi`）、西班牙语（`es`）、法语（`fr`）、阿拉伯语（`ar`）、德语（`de`）、日语（`ja`）、韩语（`ko`）与越南语（`vi`）**编写的项目知识库，无需安装额外分词器或执行数据库迁移：

- **零 DDL 多语言全文检索：** 内置 SQLite FTS5 投影支持无空格中日韩双字切分与混合脚本检索（如 `SQLite连接池`），完整保留印地语（天城文）与阿拉伯语组合音标，规范化阿拉伯语 Alef / Teh Marbuta / 变音符号变体，并支持无声调越南语（`dinh nghia du lieu` → `định nghĩa dữ liệu`）、德语 `ß`/变音字母拼写（`Groesse`/`Uebersicht`/`Strasse`）与法语连字（`coeur` → `cœur`），同时输出干净的原文摘录。
- **输入法安全、RTL 阅读与同语言 AI 输出：** 编辑器与命令面板全面内置拼音/中日韩输入法 `isComposing` 保护；阿拉伯语正文自动按从右到左（`dir="auto"`）排版，代码块与文件路径保持从左到右（`dir="ltr"`）；带引用问答、主页摘要、初始化草稿与审阅简报均自动匹配项目语言，并跨所有 Unicode 文字准确统计主页字数预算。

### 方案对比

| 方案 | 知识状态与交付阶段 | 废弃标记与替代链路 | `PreToolUse` 护栏 | 收件箱 Diff 与清扫器漂移巡检 | 本地优先 / 定价 |
| --- | --- | --- | --- | --- | --- |
| **WikiWiz by Wizmodget** | 区分已批准与探索性状态，追踪交付阶段 | 内置（`superseded-by`、废弃标记 tombstones） | 原生钩子 + MCP 回退 | 前后对比 Diff + 清扫器（Sweeper）提交漂移巡检 | **本地 100% 免费**（无付费档位，Apache-2.0） |
| **扁平 `AGENTS.md` / `CLAUDE.md`** | 无（单一扁平文件） | 仅靠手动修改 | 无（纯提示词约束） | 无 | 免费，但每轮对话上下文持续膨胀 |
| **纯 Markdown MCP** | 原始文件整段塞入 | 无 | 无 | 无 | 本地运行，缺少治理与漂移巡检 |
| **本地向量库 / 仪表盘 MCP** | 无结构文本切片 | 无 | 无 | 需切换独立浏览器标签页 | 本地运行，缺少图谱不变量且噪声高 |
| **云端托管记忆 SaaS** | 厂商托管 | 因产品而异 | 本地宿主中无护栏 | 云端控制台 | 付费订阅、云端同步、需注册账号 |
| **Confluence / Notion / Linear** | 人工项目文档 / 工单 | 手动归档 | 编程宿主中无护栏 | 外部网页界面 | 付费 SaaS，与本地 Git 脱节 |

---

## 隐私与离线保证

**无云端同步。零遥测。**

- **`wikiwiz mcp` 与 `wikiwiz hook` 100% 离线运行**，不发起任何对外网络请求。
- **零遥测、零 npm `postinstall` 信标。** 发布的 npm 包包含零运行时外部依赖、零安装期网络回调。
- **尊重隐私的被动版本更新检查（可关闭）。** 为提醒你有新版本发布，WikiWiz 界面与交互式 CLI 最多每 4 小时查询一次公开的 npm 发布元数据（`GET https://registry.npmjs.org/wikiwiz/latest`），不附带任何用户 ID、版本参数或工作区数据。你可随时在**设置 → 更新**（`Settings → Updates`）中关闭，或通过设置环境变量 `WIKIWIZ_NO_UPDATE_CHECK=1`、`DO_NOT_TRACK=1`、`CI=true` 或 `WIKIWIZ_NO_TELEMETRY=1` 禁用。
- **不收集任何敏感数据。** WikiWiz 从不收集个人身份信息（PII）、IP 地址、仓库名称、文件路径或源代码。
- **本地 `.wikiwiz/telemetry.sqlite` 严格保留在磁盘上。** 它是工作区内的 gitignored 本地 SQLite 文件，仅用于记录你的会话护栏覆盖率与本地清扫器（Sweeper）运行日志，绝不会离开你的设备。
- **仅统计公开被动分发指标。** 下载量与安装量统计完全来自公开或维护者平台计数器（npm、VS Code Marketplace、Open VSX、GitHub Releases/Traffic）以及 `wizmodget.com` 上无 Cookie 的网站分析。

阅读完整隐私政策：[`PRIVACY.md`](PRIVACY.md)。

---

## 快速开始

需要 **[Node.js](https://nodejs.org/en/download) `>= 22.16.0`**（推荐 Node 24+ LTS；直接使用 Node 内置的 `node:sqlite` 与 FTS5，零外部运行时 npm 依赖）。

```sh
npm install -g wikiwiz
# 中国大陆用户可使用 npmmirror 镜像加速：npm install -g wikiwiz --registry=https://registry.npmmirror.com

# 将 WikiWiz 的 MCP 工具、首轮技能（Turn-1 skill）与生命周期钩子接入你的编程宿主：
# 完整体验（内置界面 + MCP + 钩子）：
wikiwiz install antigravity   # Google Antigravity 2.0
wikiwiz install codex         # ChatGPT / Codex Desktop 与 CLI（不含 chatgpt.com）
wikiwiz install vscode        # VS Code（请同时安装下方的 .vsix 扩展）
# （DeepSeek Harness / DSH 用户请直接安装 wikiwiz-dsh-plugin 插件。）

# 无界面模式（MCP + 钩子，或无侧边栏固定的对话内界面）：
wikiwiz install claude-code     # Claude Code CLI（钩子 + MCP + 技能）
wikiwiz install claude-desktop  # Claude Desktop Chat 与 Code（对话内 MCP App 界面；不含 claude.ai）
wikiwiz install cursor          # Grok Build Desktop，原 Cursor（~/.cursor）
wikiwiz install grok-build      # Grok Build CLI/TUI（~/.grok）
wikiwiz install kiro            # AWS Kiro

# 离线检查本地配置接入、MCP 工具、钩子与知识捕获覆盖率
# （完成后请重启目标宿主以加载 WikiWiz）：
wikiwiz doctor
```

> **提示：** 请全局安装 `wikiwiz`（`npm install -g wikiwiz`），不要通过临时的 `npx` / `pnpm dlx` 缓存来执行 `wikiwiz install`，以确保宿主配置指向稳定的可执行文件路径。

### ChatGPT / Codex 桌面端（`wikiwiz install codex`）

`wikiwiz install codex` 会在 `~/.codex` 中安装本地 WikiWiz 插件（`wikiwiz@wikiwiz-local`）以及生命周期钩子与技能（Codex CLI 会在终端中自动共享同一插件 MCP 服务器与钩子）。

1. **完全退出并重新打开** ChatGPT / Codex 桌面应用（macOS 上按 `⌘Q`）。
2. 在左侧边栏打开 **更多（More）→ WikiWiz**（或在任意对话的 **Open** 标签页中打开 **WikiWiz**）。
3. **固定到左侧边栏：** 点击 **更多（More）→ 自定义侧边栏（Customize sidebar）** 并启用 **WikiWiz**，即可使其常驻左侧顶栏。

### Claude Desktop（`wikiwiz install claude-desktop`）

`wikiwiz install claude-desktop` 会将 WikiWiz 安全写入 `claude_desktop_config.json`（保留现有偏好设置与其他 MCP 服务器），提供对话内 / 侧边面板交互式 MCP App 界面及 `+` 菜单快捷入口。

1. **完全退出并重新打开** Claude Desktop（macOS 上按 `⌘Q`）。
2. 在任意 **Chat** 或 **Code** 对话中直接让 Claude **“Open WikiWiz”**（或点击 **`+` → Plugins → Open WikiWiz** / **Review WikiWiz Inbox**），点击卡片上的展开按钮即可切换为侧边面板或全屏视图。小贴士：将打开了 WikiWiz 的对话置顶（**`···` → Pin**），即可在 Claude 侧边栏顶部一键直达。
3. *（可选：为 Claude Code 启用钩子与对话提炼）* 同时运行 `wikiwiz install claude-code` 以配置 `SessionStart` / `PreToolUse` / `PostToolUse` / `Stop` / `SessionEnd` 钩子。

> **提示：** 由于 Claude Desktop 目前不允许本地 stdio MCP 服务器固定到左侧边栏，即使其支持在对话内渲染交互式 WikiWiz 界面，仍归类在**完整体验**之外。

### VS Code 编辑器界面（`.vsix`）

从 VS Code Marketplace、Open VSX 或 [GitHub Releases](https://github.com/Wizmodget/wikiwiz/releases) 附件安装 **`wizmodget.wikiwiz-vscode`**，即可在 **VS Code** 中获得原生侧边栏与全标签页阅读工作区（`WikiWiz: Open Workspace` 或侧边栏顶部的书本图标）、所见即所得编辑器、收件箱提案审阅与系统流向图。

> **VS Code 首次会话提示：** 如果安装后首次启动智能体会话时提示 `MCP server "WikiWiz" is blocked by the managed policy`，请重新加载 VS Code 窗口后再开启新会话。

### 支持的宿主与能力矩阵

WikiWiz 将宿主清晰划分为两种模式，并与 `wikiwiz doctor` 的输出逐字对应：**完整体验（Full Experience）**（嵌入式界面 + MCP 工具 + 钩子）与**无界面模式（Headless）**（MCP 工具 + 钩子，无内置界面）。若某个宿主未开放原生生命周期钩子或本地对话记录格式，WikiWiz 会如实通过 MCP 工具与标准 `SKILL.md` 回退，绝不虚报原生支持。如果你正在使用**无界面模式**的宿主并希望使用可视化阅读与收件箱界面，在独立的 `wikiwiz open` 启动器发布前，可在任一完整体验宿主（Antigravity、ChatGPT / Codex 桌面端、DSH 或 VS Code）中打开同一个项目。

#### 完整体验（界面 + MCP + 钩子）

| 宿主 | 安装 / 接入方式 | MCP 工具 | 首轮上下文 | 编辑前护栏 | 自动捕获 / 结束钩子 | 对话记录提炼 | 原生界面 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Google Antigravity 2.0**（`antigravity`） | `wikiwiz install antigravity` | 6 个 MCP 工具 | 原生钩子（`SessionStart`） | 原生钩子（`PreToolUse`） | 原生钩子（`Stop`） | 原生适配器 | MCP App 界面（`SEP-1865`） |
| **ChatGPT / Codex (Desktop & CLI)**（`codex`） | `wikiwiz install codex` | 6 个 MCP 工具 | 原生钩子（`SessionStart`） | 原生钩子（`PreToolUse`） | 原生钩子（`Stop` + `SessionEnd`） | 原生适配器 | MCP App 界面（`SEP-1865` + OpenAI 扩展） |
| **DeepSeek Harness (DSH)**（`dsh`） | `wikiwiz-dsh-plugin` | 进程内集成（6 个工具） | 原生钩子（进程内） | 原生钩子（进程内） | 原生钩子（`turn/end`） | 原生适配器 | 原生界面（左侧边栏） |
| **VS Code (Copilot Agent Mode)**（`vscode`） | `wikiwiz install vscode` + `.vsix` | 6 个 MCP 工具 | 原生钩子（`SessionStart`） | 原生钩子（`PreToolUse`） | 原生钩子（`Stop`） | 宿主未开放 | VS Code 扩展（`.vsix`） |

#### 无界面模式（MCP + 钩子，或无侧边栏固定的对话内界面）

| 宿主 | 安装 / 接入方式 | MCP 工具 | 首轮上下文 | 编辑前护栏 | 自动捕获 / 结束钩子 | 对话记录提炼 | 原生界面 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Claude Code (CLI)**（`claude-code`） | `wikiwiz install claude-code` | 6 个 MCP 工具 | 原生钩子（`SessionStart`） | 原生钩子（`PreToolUse`） | 原生钩子（`Stop` + `SessionEnd`） | 原生适配器 | 宿主未开放 |
| **Claude Desktop (Chat & Code)**（`claude-desktop`） | `wikiwiz install claude-desktop` | 6 个 MCP 工具 | MCP 回退（MCP Fallback） | 宿主未开放 | MCP 回退（MCP Fallback） | 宿主未开放 | MCP App 界面（对话内 / 侧边面板；无侧边栏固定） |
| **Grok Build Desktop（原 Cursor）**（`cursor`） | `wikiwiz install cursor` | 6 个 MCP 工具 | 原生钩子（`sessionStart`） | 原生钩子（`preToolUse` + `beforeShellExecution`） | 原生钩子（`stop` + `sessionEnd`） | 原生适配器（`CursorTranscriptAdapter`） | 宿主未开放 |
| **Grok Build CLI**（`grok-build`） | `wikiwiz install grok-build` | 6 个 MCP 工具 | 原生钩子（`SessionStart`） | 原生钩子（`PreToolUse`） | 技能回退（Skill Fallback） | 宿主未开放 | 宿主未开放 |
| **AWS Kiro**（`kiro`） | `wikiwiz install kiro` | 6 个 MCP 工具 | MCP 回退（MCP Fallback） | 原生钩子（`PreToolUse`） | 原生钩子（`AgentStop`） | 宿主未开放 | 宿主未开放 |

#### 暂不支持与已弃用目标

- **`v1.2.x` 暂不支持：** **`claude.ai`** 网页/云端会话*（本地请使用 **Claude Desktop** 并运行 `wikiwiz install claude-desktop`，或使用 **Claude Code CLI** 运行 `wikiwiz install claude-code`）*、**`chatgpt.com`** 网页版*（完整体验请使用 **ChatGPT / Codex 桌面端** 并运行 `wikiwiz install codex`）*，以及无法启动本地 stdio MCP 服务器的纯云端智能体。其他未列出的本地 MCP 客户端仍可通过 `wikiwiz mcp` 手动连接（不受官方支持——不提供自动安装器、钩子或界面）。
- **已弃用的旧版 CLI 目标***（仅为向后兼容保留并输出弃用警告；不受官方支持）*：
  - `windsurf` — **Devin***（原 Windsurf）*：仅写入旧版 `~/.codeium/windsurf/` 配置；未针对 Devin Desktop 原生本地智能体进行验证。
  - `cline` — **Replit / Cline***（原 Cline，于 2026 年 12 月被 Replit 收购）*：仅写入旧版 Cline BYOK 配置，不会配置 Replit 的托管 Agent。
- **已移除：** **Roo Code**（已于 2026 年 5 月停止服务）。

> 可随时运行 `wikiwiz doctor`（或 `wikiwiz doctor --json`）离线审计本地配置文件并查看实时 `capabilityMatrix`（`networkCalls: 0`）。由于 `doctor` 完全离线运行，安装或更新后请务必重启目标宿主以确认其已加载 WikiWiz。

---

## 核心 CLI 命令

```sh
wikiwiz verify [--worktree | --ref <git-ref>] [--json]   # 亚秒级离线图谱校验
wikiwiz index [--worktree | --ref <git-ref>] [--json]    # 重建可丢弃的 .wikiwiz/*.sqlite 索引文件
wikiwiz compile --scope <selector> [--budget <tokens>]   # 生成确定性的范围限定 ContextPack
wikiwiz sweep [--if-dirty | --all-registered] [--json]   # 运行完整 Sweeper 巡检（对话记录、提交与漂移）
wikiwiz mcp [--ui-apps] [--workspace <path>]             # 零外网请求的 stdio MCP JSON-RPC 2.0 服务器
wikiwiz hook <session-start|pre-tool-use|post-tool-use|stop> --harness <name>
wikiwiz install <harness> [--dry-run] [--json]           # 在用户作用域中接入 MCP、技能与生命周期钩子
wikiwiz doctor [--json]                                  # 离线安装诊断与七大支柱捕获审计
wikiwiz sync                                             # 使用隔离索引仅提交 wiki/ 变更
wikiwiz workspace add <path> [--name <label>]            # 在 ~/.wikiwiz/registry.json 中注册工作区
wikiwiz workspace rename <path-or-id> --name <label>     # 重命名已注册工作区的显示名称
wikiwiz workspace remove <path>                          # 取消注册工作区（绝不删除本地文件）
wikiwiz update [--check | --apply]                       # 检查新版本或执行全局升级
```

---

## 卸载与清理

```sh
npm uninstall -g wikiwiz
```

- **编辑器 / DSH 插件：** 如已安装，可在 VS Code 扩展中卸载 **`wizmodget.wikiwiz-vscode`**，或在 DeepSeek Harness 中移除 **`wikiwiz-dsh-plugin`**。
- **宿主配置清理：** 移除 `wikiwiz install` 写入对应宿主配置目录中的 `wikiwiz` MCP 服务器、钩子与技能条目（例如 `~/.gemini/config/plugins/wikiwiz`、`~/.claude.json` 与 `~/.claude/settings.json`、`~/.codex/`、`~/.cursor/`、`~/.grok/`、`~/.kiro/`，或 VS Code 用户目录的 `mcp.json` 与 `~/.copilot/`），随后重启宿主即可。
- **Markdown 文档零破坏：** 卸载不会删除你的纯 Markdown 文档（`wiki/` 或 `~/.wikiwiz/vaults/`）；如不再需要，可随时直接删除可丢弃的本地 SQLite 索引（`.wikiwiz/*.sqlite`）以及 `~/.wikiwiz/` 目录。

---

## 仓库目录结构

| 路径 | 职责 |
| --- | --- |
| `packages/cli/` | 独立零依赖的 **`wikiwiz`** npm CLI（打包 core、runtime、UI、MCP 与 `mcp-app.js`） |
| `packages/dsh-plugin/` | 面向 DeepSeek Harness 的独立零依赖 **`wikiwiz-dsh-plugin`** 插件包 |
| `packages/vscode/` | 离线打包为 **`wikiwiz-vscode-1.2.0.vsix`** 的通用 Code-OSS 扩展 |
| `packages/core/` | 无界面图谱解析器、编译器、Git 对象读取器、SQLite 旁路索引、采集器与巡检引擎（`private`） |
| `packages/runtime/` | 宿主无关的工作区运行时、RPC 服务、6 个按需拉取工具与跨宿主护栏（`private`） |
| `packages/ui/` | DSH、VS Code Webview 与 `SEP-1865` MCP Apps 共用的可移植 `WikiWebShell` 界面（`private`） |
| `packages/mcp/` | 零依赖 JSON-RPC 2.0 stdio MCP 服务器与 `SEP-1865` MCP App 打包器（`private`） |
| `PRIVACY.md` | 完整的零遥测、离线运行与被动版本检查政策 |
| `CHANGELOG.md` | 面向用户的版本历史与更新日志 |

---

## 本地开发

需要 **Node.js `>= 22.16.0`** 与 **pnpm**：

```sh
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

所有测试均 100% 离线运行，不发起任何网络请求。如需在本地同时打包 VS Code `.vsix` 扩展：

```sh
pnpm --filter @wikiwiz/vscode build
```

---

## 开源协议

基于 **Apache License, Version 2.0** 许可协议发布——详见 [`LICENSE`](LICENSE) 与 [`NOTICE`](NOTICE)。

---

## 反馈与交流

欢迎中文用户直接在 [GitHub Issues](https://github.com/Wizmodget/wikiwiz/issues) 或 [GitHub Discussions](https://github.com/Wizmodget/wikiwiz/discussions) 中使用中文提交问题、建议或使用体验。

也欢迎添加微信 **`wizmodget`**（备注 `WikiWiz`），分享反馈与截图，或加入中文用户交流小群。
