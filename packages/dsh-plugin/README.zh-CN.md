# `wikiwiz-dsh-plugin` — WikiWiz by Wizmodget

**简体中文** | [English](README.md) | [完整项目 README（中文）](../../README.zh-CN.md)

**无云端同步。零遥测。本地 100% 免费（Paid Tier: None）。**

面向 **DeepSeek Harness (DSH)**（`>=0.2.2-rc.1 <1.0.0`，需 [Node.js](https://nodejs.org/en/download) `>= 22.16.0`，内置 `node:sqlite` 与 FTS5）的编译型 Git 组织上下文图谱（`wiki/`）、首轮按需拉取技能与原生左侧边栏 WikiWiz 工作区界面。

本插件以独立、零运行时外部依赖的单包形式发布，不含任何 `postinstall` 脚本或网络信标。

## 安装

在 DeepSeek Harness (DSH) 中安装 **`wikiwiz-dsh-plugin`**（例如通过插件管理或 `dsh plugin add wikiwiz-dsh-plugin`）。

> **中国大陆镜像提示：** 通过 npm 安装相关 CLI 或插件包时，可附加 `--registry=https://registry.npmmirror.com` 加速下载。

## 支持层级与能力矩阵（`D016`）

**DeepSeek Harness (DSH)** 是 WikiWiz 的**完整体验（Full Experience）**宿主，完全在进程内运行共享运行时、护栏、会话提炼器与 `WikiWebShell` 界面。以下分级与 `wikiwiz doctor` 输出逐字一致：

### 完整体验（界面 + MCP + 钩子）

| 宿主 | MCP 工具 | 首轮上下文 | 编辑前护栏 | 自动捕获 / 结束钩子 | 对话记录提炼 | 原生界面 |
| --- | --- | --- | --- | --- | --- | --- |
| **DeepSeek Harness (DSH)**（`dsh`） | 进程内集成 | 原生钩子 | 原生钩子 | 原生钩子 | 原生适配器 | 原生界面 |
| **Google Antigravity 2.0**（`antigravity`） | 6 个 MCP 工具 | 原生钩子 | 原生钩子 | 原生钩子 | 原生适配器 | MCP App 界面 |
| **ChatGPT / Codex (Desktop & CLI)**（`codex`） | 6 个 MCP 工具 | 原生钩子 | 原生钩子 | 原生钩子 | 原生适配器 | MCP App 界面 |
| **VS Code (Copilot Agent Mode)**（`vscode`） | 6 个 MCP 工具 | 原生钩子 | 原生钩子 | 原生钩子 | 宿主未开放 | VS Code 扩展（`.vsix`） |

### 无界面模式（MCP + 钩子，或不支持侧边栏固定的对话内界面）

| 宿主 | MCP 工具 | 首轮上下文 | 编辑前护栏 | 自动捕获 / 结束钩子 | 对话记录提炼 | 原生界面 |
| --- | --- | --- | --- | --- | --- | --- |
| **Claude Code (CLI)**（`claude-code`） | 6 个 MCP 工具 | 原生钩子 | 原生钩子 | 原生钩子 | 原生适配器 | 宿主未开放 |
| **Claude Desktop (Chat & Code)**（`claude-desktop`） | 6 个 MCP 工具 | MCP 回退 | 宿主未开放 | MCP 回退 | 宿主未开放 | MCP App 界面（对话内 / 侧边面板） |
| **Grok Build Desktop（原 Cursor）**（`cursor`） | 6 个 MCP 工具 | 原生钩子 | 原生钩子 | 原生钩子 | 原生适配器 | 宿主未开放 |
| **Grok Build CLI**（`grok-build`） | 6 个 MCP 工具 | 原生钩子 | 原生钩子 | 技能回退 | 宿主未开放 | 宿主未开放 |
| **AWS Kiro**（`kiro`） | 6 个 MCP 工具 | MCP 回退 | 原生钩子 | 原生钩子 | 宿主未开放 | 宿主未开放 |

## 隐私与离线保证（`D014`）

- 基于 Git 支持的纯 Markdown（可与项目文件分开存放，或保存在仓库的 `wiki/` 目录中，`D018`）以及可随时重建的本地 gitignored `.wikiwiz/*.sqlite` 索引，100% 本地运行。
- 智能体工具与护栏路径不发起任何对外网络请求（`mcp_and_hook_outbound_network_calls: 0`），无静默遥测上报，也无 `postinstall` 信标。
- **尊重隐私的被动版本更新检查（可关闭，`D014` §1a）：** WikiWiz 界面最多每 4 小时查询一次公开的 npm 发布元数据（`GET https://registry.npmjs.org/wikiwiz/latest`，本地缓存于 `~/.wikiwiz/update-check.json`），不发送任何用户 ID、版本参数或工作区数据。可随时在**设置 → 更新**（`Settings → Updates`）中关闭，或设置 `WIKIWIZ_NO_UPDATE_CHECK=1`、`DO_NOT_TRACK=1`、`CI=true`、`WIKIWIZ_NO_TELEMETRY=1`。
- 不收集任何 PII、IP 地址、仓库名称、文件路径或源代码。
- 完整政策：[`PRIVACY.md`](https://github.com/Wizmodget/wikiwiz/blob/main/PRIVACY.md)。

## 相关链接

- 官方网站：https://wizmodget.com/wikiwiz （短链接：https://wikiwiz.ai）
- 源码仓库：https://github.com/Wizmodget/wikiwiz
- 开源协议：**Apache-2.0**（`LICENSE`、`NOTICE`）

## 反馈与交流

欢迎直接在 [GitHub Issues](https://github.com/Wizmodget/wikiwiz/issues) 或 [GitHub Discussions](https://github.com/Wizmodget/wikiwiz/discussions) 中使用中文提交问题与建议，或添加微信 **`wizmodget`**（备注 `WikiWiz`）分享反馈、截图及加入中文用户交流小群。
