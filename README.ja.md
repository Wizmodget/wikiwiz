<!-- wikiwiz-readme-source-sha256: dec6e32763c498bc691143e9a9d5c1da1f498830c40a4309f4ad9999fc3fed1d -->
# WikiWiz by Wizmodget

[English](README.md) | [简体中文](README.zh-CN.md) | [हिन्दी](README.hi.md) | [Español](README.es.md) | [Français](README.fr.md) | [العربية](README.ar.md) | [Deutsch](README.de.md) | **日本語** | [한국어](README.ko.md) | [Tiếng Việt](README.vi.md)

**コーディングエージェントとエディタのための、Git ベースのコンパイル型組織メモリ＆プルファースト（Pull-First）AI ガードレール。**

**ローカル 100% 無料 · Paid Tier: None · アカウント不要 · クラウド同期なし · テレメトリゼロ。**

WikiWiz はコーディングハーネス内で直接動作し（ネイティブのライフサイクルフック + 外部通信ゼロの軽量 stdio MCP サーバー）、**Full Experience** ホストでは組み込み UI（Home 概要、ビジュアル Markdown エディタ、Inbox の Before/After 差分、System flow マップ）を提供します。CLI やエージェント中心のハーネスでは **Headless** モード（MCP ツール + ガードレール、組み込み UI なし）として動作します。永続的な意思決定・仕様・不変条件・既知の落とし穴をプレーンな Markdown（プロジェクトファイルと分離、またはリポジトリ内の `wiki/`）に保存し、再構築可能なローカル SQLite インデックス（`.wikiwiz/*.sqlite`）へコンパイルして、単一のローカルコードベースからプルファーストのガードレールを適用します。

### トークン消費とプルファースト設計

- **6 つの標準プルファースト MCP ツール**（`wikiwiz_search`、`node_read`、`graph_impact`、`wikiwiz_check`、`wikiwiz_capture`、`proposals_submit`）と、任意の `wikiwiz_open` MCP App ランチャー（`--ui-apps` 有効時はモデル向け `7` ツール、アプリ専用 UI RPC ブリッジ `2` ツールは `visibility: ["app"]` で非表示）。
- **一括プリロードなし：** MCP では Turn-1 マップ `<= 250` トークン（DSH では `<= 350`）、検索ヒットは約 100 トークン。完全な `L2` Markdown を読む前に階層読み込み（`L0` 約 30 トークン、`L1` 約 200 トークン）を行います。

### 10 言語ナレッジベースのネイティブ対応

WikiWiz は外部トークナイザやデータベース移行なしで、**英語、簡体字中国語（`zh-CN`）、ヒンディー語（`hi`）、スペイン語（`es`）、フランス語（`fr`）、アラビア語（`ar`）、ドイツ語（`de`）、日本語（`ja`）、韓国語（`ko`）、ベトナム語（`vi`）** のリポジトリにネイティブ対応しています：

- **Zero-DDL 多言語全文検索：** 内蔵 SQLite FTS5 プロジェクションにより、スペース区切りのない日本語（漢字・ひらがな・カタカナ）・中国語・韓国語のバイグラム検索および混在語（例：`SQLite接続プール`）に対応。ヒンディー語（デーヴァナーガリー）やアラビア語の結合記号も保持し、アラビア語のアリフ／ターマルブータ／母音記号を正規化、さらに声調記号なしベトナム語（`dinh nghia du lieu` → `định nghĩa dữ liệu`）、ドイツ語 `ß`/ウムラウト（`Groesse`/`Uebersicht`/`Strasse`）、フランス語合字（`coeur` → `cœur`）もクリーンな原文スニペット付きで検索できます。
- **IME 変換保護・RTL 表示・同言語 AI 出力：** ビジュアルエディタや Command Palette 全体で `isComposing` ガードを実装し、日本語 IME 変換確定時の誤改行や誤送信を防止。アラビア語本文は右から左（`dir="auto"`）、コードブロックやファイルパスは左から右（`dir="ltr"`）で表示します。引用付き回答・Home 要約・オンボーディング下書き・レビューブリーフはすべてプロジェクト言語に自動適合し、全 Unicode 文字種で Home 語数上限を正確に計測します。

### 他のアプローチとの比較

| アプローチ | 状態管理とデリバリー | 廃止印（Tombstone）と置換 | `PreToolUse` ガードレール | Inbox 差分と Sweeper 監査 | ローカル優先 / 価格 |
| --- | --- | --- | --- | --- | --- |
| **WikiWiz by Wizmodget** | 承認済み・下書き・デリバリー状態を分離 | 標準搭載（`superseded-by`、Tombstone） | ネイティブフック + MCP フォールバック | Before/After 差分 + コミット連動ドリフト監査 | **ローカル 100% 無料**（`Paid Tier: None`、Apache-2.0） |
| **単一 `AGENTS.md` / `CLAUDE.md`** | なし（単一フラットファイル） | 手動編集のみ | なし（プロンプト頼み） | なし | 無料だが毎ターンコンテキストが肥大化 |
| **単純 Markdown MCP** | ファイル丸ごと投入 | なし | なし | なし | ローカルだが統制やドリフト監査なし |
| **ローカルベクトル / ダッシュボード MCP** | 非構造チャンク | なし | なし | 別ブラウザタブ | ローカルだが不変条件がなくノイズ増 |
| **クラウド記憶 SaaS** | ベンダー管理 | 製品による | ローカルハーネスに非対応 | クラウド管理画面 | 有料プラン、クラウド同期、アカウント必須 |
| **Confluence / Notion / Linear** | 人間向け PM ドキュメント / チケット | 手動アーカイブ | コーディングハーネスに非対応 | 外部 Web UI | 有料 SaaS、ローカル Git と分断 |

---

## プライバシーとオフライン保証

**クラウド同期なし。テレメトリゼロ。**

- **`wikiwiz mcp` と `wikiwiz hook` は 100% オフライン動作**し、外部ネットワーク通信を一切行いません。
- **テレメトリゼロ・npm `postinstall` ビーコンゼロ。** 公開パッケージは実行時外部 npm 依存ゼロ、インストール時ネットワーク通信ゼロです。
- **プライバシーに配慮した受動的アップデート確認（オプトアウト可）。** 新バージョンの通知のため、UI と対話型 CLI は最大 4 時間に 1 回、公開 npm メタデータ（`GET https://registry.npmjs.org/wikiwiz/latest`）のみをユーザー ID・バージョン情報・ワークスペース情報ゼロで確認します。**Settings → Updates** または `WIKIWIZ_NO_UPDATE_CHECK=1`、`DO_NOT_TRACK=1`、`CI=true`、`WIKIWIZ_NO_TELEMETRY=1` でいつでも無効化できます。
- **機密データは一切収集しません。** PII、IP アドレス、リポジトリ名、ファイルパス、ソースコードは一切収集しません。
- **ローカル `.wikiwiz/telemetry.sqlite` は端末内のみに保存。** セッションのガードレール網羅率や Sweeper 実行履歴を記録する gitignore 対象のローカル SQLite ファイルで、外部へ送信されることはありません。
- **配布指標は受動的な公開カウントのみ。** ダウンロード数は公開レジストリ（npm、VS Code Marketplace、Open VSX、GitHub Releases/Traffic）と `wizmodget.com` の Cookie レス計測のみに基づきます。

詳細は [`PRIVACY.md`](PRIVACY.md) をご覧ください。

---

## クイックスタート

**[Node.js](https://nodejs.org/en/download) `>= 22.16.0`** が必要です（Node 24+ LTS 推奨。Node 標準の `node:sqlite` + FTS5 を使用し、外部実行時 npm 依存はゼロです）。

```sh
npm install -g wikiwiz

# ハーネスに WikiWiz MCP ツール・Turn-1 スキル・ライフサイクルフックを接続：
# Full Experience（UI + MCP + フック）：
wikiwiz install antigravity   # Google Antigravity 2.0
wikiwiz install codex         # ChatGPT / Codex Desktop & CLI（chatgpt.com は対象外）
wikiwiz install vscode        # VS Code（下の .vsix 拡張機能もインストール）
# （DeepSeek Harness / DSH は wikiwiz-dsh-plugin をインストール。）

# Headless（MCP + フック、またはサイドバー固定なしのチャット内 UI）：
wikiwiz install claude-code     # Claude Code CLI（フック + MCP + スキル）
wikiwiz install claude-desktop  # Claude Desktop Chat & Code（チャット内 MCP App UI；claude.ai は対象外）
wikiwiz install cursor          # Grok Build Desktop、旧 Cursor（~/.cursor）
wikiwiz install grok-build      # Grok Build CLI/TUI（~/.grok）
wikiwiz install kiro            # AWS Kiro

# ローカル設定・MCP ツール・フック・キャプチャ網羅率をオフライン検証
# （その後、対象ホストを再起動して WikiWiz を読み込みます）：
wikiwiz doctor
```

> **注意：** 一時的な `npx` / `pnpm dlx` キャッシュではなくグローバルインストール（`npm install -g wikiwiz`）を使用すると、ハーネス設定が安定した実行パスを参照できます。

### ChatGPT / Codex Desktop（`wikiwiz install codex`）

`wikiwiz install codex` は、`~/.codex` にローカル WikiWiz プラグイン（`wikiwiz@wikiwiz-local`）とライフサイクルフック・スキルをインストールします（Codex CLI もターミナルから同じプラグイン MCP サーバーとフックを自動共有します）。

1. ChatGPT / Codex デスクトップアプリを**完全終了して再起動**します（macOS は `⌘Q`）。
2. 左サイドバーの **More → WikiWiz** から開きます（または任意のスレッド内の **Open** タブから **WikiWiz** を開けます）。
3. **左サイドバーにピン留め：** **More → Customize sidebar** を開き、**WikiWiz** をオンにすると常に左サイドバー上部に固定されます。

### Claude Desktop（`wikiwiz install claude-desktop`）

`wikiwiz install claude-desktop` は既存の設定や MCP サーバーを保持したまま `claude_desktop_config.json` に WikiWiz を追加し、チャット内／サイドパネル MCP App UI と `+` メニューショートカットを提供します。

1. Claude Desktop を**完全終了して再起動**します（macOS は `⌘Q`）。
2. **Chat** または **Code** の会話で Claude に **「Open WikiWiz」** と指示（または **`+` → Plugins → Open WikiWiz**／**Review WikiWiz Inbox** を選択）し、カードの展開ボタンでサイドパネルや全画面に切り替えられます。ヒント：WikiWiz を開いたチャットをピン留め（**`···` → Pin**）すると、Claude のサイドバー上部からワンクリックで開けます。
3. *（Claude Code のフック・会話ログ抽出も使う場合）* `wikiwiz install claude-code` も併せて実行してください。

> **注意：** Claude Desktop は現在ローカル stdio MCP サーバーの左サイドバー固定に対応していないため、チャット内で UI を表示できるものの **Full Experience** には含めず Headless 枠としています。

### VS Code エディタ UI（`.vsix`）

VS Code Marketplace、Open VSX、または [GitHub Releases](https://github.com/wizmodget/wikiwiz/releases) の `.vsix` から **`wizmodget.wikiwiz-vscode`** をインストールすると、**VS Code** 内でネイティブのサイドバーと全タブワークスペース（`WikiWiz: Open Workspace` またはサイドバー上部の本アイコン）、WYSIWYG エディタ、Inbox レビュー、System flow グラフが利用できます。

> **VS Code 初回セッションの注意：** インストール直後の初回エージェントセッションで `MCP server "WikiWiz" is blocked by the managed policy` と表示された場合は、VS Code ウィンドウをリロードしてから新しいセッションを開始してください。

### 対応ハーネスと機能マトリクス

WikiWiz は `wikiwiz doctor` の出力そのままに、ハーネスを **Full Experience**（組み込み UI + MCP ツール + フック）と **Headless**（MCP ツール + フック、組み込み UI なし）の 2 モードに分類します。ネイティブフックやローカル会話ログ形式を持たないホストでは、MCP ツールと標準 `SKILL.md` へ誠実にフォールバックします。**Headless** ハーネス利用中にビジュアル閲覧・Inbox UI を使いたい場合は、単独起動の `wikiwiz open` が出るまで同じフォルダを Full Experience ホスト（Antigravity / ChatGPT・Codex Desktop / DSH / VS Code）で開くだけで共有できます。

#### Full Experience（UI + MCP + フック）

| ハーネス | インストール / 接続 | MCP ツール | Turn-1 コンテキスト | 編集前ガードレール | 自動キャプチャ / Stop | 会話ログ抽出 | ネイティブ UI |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Google Antigravity 2.0** (`antigravity`) | `wikiwiz install antigravity` | 6 MCP ツール | ネイティブフック (`SessionStart`) | ネイティブフック (`PreToolUse`) | ネイティブフック (`Stop`) | ネイティブアダプタ | MCP App UI (`SEP-1865`) |
| **ChatGPT / Codex (Desktop & CLI)** (`codex`) | `wikiwiz install codex` | 6 MCP ツール | ネイティブフック (`SessionStart`) | ネイティブフック (`PreToolUse`) | ネイティブフック (`Stop` + `SessionEnd`) | ネイティブアダプタ | MCP App UI (`SEP-1865` + OpenAI 拡張) |
| **DeepSeek Harness (DSH)** (`dsh`) | `wikiwiz-dsh-plugin` | インプロセス（6 ツール） | ネイティブフック（インプロセス） | ネイティブフック（インプロセス） | ネイティブフック (`turn/end`) | ネイティブアダプタ | ネイティブ UI（左サイドバー） |
| **VS Code (Copilot Agent Mode)** (`vscode`) | `wikiwiz install vscode` + `.vsix` | 6 MCP ツール | ネイティブフック (`SessionStart`) | ネイティブフック (`PreToolUse`) | ネイティブフック (`Stop`) | ホスト非公開 | VS Code 拡張機能 (`.vsix`) |

#### Headless（MCP + フック、またはサイドバー固定なしのチャット内 UI）

| ハーネス | インストール / 接続 | MCP ツール | Turn-1 コンテキスト | 編集前ガードレール | 自動キャプチャ / Stop | 会話ログ抽出 | ネイティブ UI |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Claude Code (CLI)** (`claude-code`) | `wikiwiz install claude-code` | 6 MCP ツール | ネイティブフック (`SessionStart`) | ネイティブフック (`PreToolUse`) | ネイティブフック (`Stop` + `SessionEnd`) | ネイティブアダプタ | ホスト非公開 |
| **Claude Desktop (Chat & Code)** (`claude-desktop`) | `wikiwiz install claude-desktop` | 6 MCP ツール | MCP フォールバック | ホスト非公開 | MCP フォールバック | ホスト非公開 | MCP App UI（チャット内／サイドパネル；サイドバー固定不可） |
| **Grok Build Desktop（旧 Cursor）** (`cursor`) | `wikiwiz install cursor` | 6 MCP ツール | ネイティブフック (`sessionStart`) | ネイティブフック (`preToolUse` + `beforeShellExecution`) | ネイティブフック (`stop` + `sessionEnd`) | ネイティブアダプタ (`CursorTranscriptAdapter`) | ホスト非公開 |
| **Grok Build CLI** (`grok-build`) | `wikiwiz install grok-build` | 6 MCP ツール | ネイティブフック (`SessionStart`) | ネイティブフック (`PreToolUse`) | スキルフォールバック | ホスト非公開 | ホスト非公開 |
| **AWS Kiro** (`kiro`) | `wikiwiz install kiro` | 6 MCP ツール | MCP フォールバック | ネイティブフック (`PreToolUse`) | ネイティブフック (`AgentStop`) | ホスト非公開 | ホスト非公開 |

#### 非対応・非推奨ターゲット

- **`v1.2.x` 非対応：** **`claude.ai`** Web/クラウドセッション*（ローカルでは `wikiwiz install claude-desktop` で **Claude Desktop**、または `wikiwiz install claude-code` で **Claude Code CLI** を利用）*、**`chatgpt.com`** Web 版*（Full Experience は `wikiwiz install codex` で **ChatGPT / Codex Desktop** を利用）*、ローカル stdio MCP サーバーを起動できないクラウド専用エージェント。その他のローカル MCP クライアントは `wikiwiz mcp` で手動接続可能です（公式サポート外：インストーラ・フック・UI なし）。
- **非推奨レガシー CLI ターゲット***（後方互換のため警告付きで維持、公式サポート外）*：
  - `windsurf` — **Devin***（旧 Windsurf）*：旧 `~/.codeium/windsurf/` 設定のみ出力。Devin Desktop ネイティブエージェントでは未検証。
  - `cline` — **Replit / Cline***（旧 Cline、2026 年 12 月に Replit が買収）*：旧 Cline BYOK 設定のみ出力し、Replit ホスト型 Agent は設定しません。
- **削除済み：** **Roo Code**（2026 年 5 月サービス終了）。

> `wikiwiz doctor`（または `wikiwiz doctor --json`）をいつでも実行して、ローカル設定と `capabilityMatrix` をオフライン監査（`networkCalls: 0`）できます。オフライン検証のため、インストール後は必ず対象ホストを再起動して読み込みを確認してください。

---

## 主な CLI コマンド

```sh
wikiwiz verify [--worktree | --ref <git-ref>] [--json]   # 1 秒未満のオフライングラフ検証
wikiwiz index [--worktree | --ref <git-ref>] [--json]    # 再構築可能な .wikiwiz/*.sqlite インデックスを再生成
wikiwiz compile --scope <selector> [--budget <tokens>]   # スコープ指定の決定的 ContextPack 生成
wikiwiz sweep [--if-dirty | --all-registered] [--json]   # Sweeper 全体監査（会話ログ・コミット・ドリフト）
wikiwiz mcp [--ui-apps] [--workspace <path>]             # 外部通信ゼロの stdio MCP JSON-RPC 2.0 サーバー
wikiwiz hook <session-start|pre-tool-use|post-tool-use|stop> --harness <name>
wikiwiz install <harness> [--dry-run] [--json]           # ユーザースコープに MCP・スキル・フックを接続
wikiwiz doctor [--json]                                  # オフライン設定＆7 本柱キャプチャ監査
wikiwiz sync                                             # 分離インデックスによる wiki/ 専用 Git コミット
wikiwiz workspace add <path> [--name <label>]            # ~/.wikiwiz/registry.json にワークスペース登録
wikiwiz workspace rename <path-or-id> --name <label>     # 登録済みワークスペースの表示名を変更
wikiwiz workspace remove <path>                          # ワークスペース登録解除（ファイル削除なし）
wikiwiz update [--check | --apply]                       # アップデート確認またはグローバル更新適用
```

---

## アンインストール

```sh
npm uninstall -g wikiwiz
```

- **エディタ＆DSH プラグイン：** インストール済みの場合は VS Code 拡張機能から **`wizmodget.wikiwiz-vscode`** をアンインストール、または DeepSeek Harness から **`wikiwiz-dsh-plugin`** を削除してください。
- **ハーネス設定の削除：** `wikiwiz install` が各ハーネス設定ディレクトリ（例：`~/.gemini/config/plugins/wikiwiz`、`~/.claude.json` と `~/.claude/settings.json`、`~/.codex/`、`~/.cursor/`、`~/.grok/`、`~/.kiro/`、または VS Code ユーザー `mcp.json` と `~/.copilot/`）へ書き込んだ `wikiwiz` MCP サーバー・フック・スキル設定を削除し、ホストを再起動します。
- **ローカルドキュメントは安全に保持：** アンインストールしてもプレーン Markdown（`wiki/` や `~/.wikiwiz/vaults/`）は削除されません。不要になった場合、ローカル SQLite インデックス（`.wikiwiz/*.sqlite`）と `~/.wikiwiz/` はいつでも削除できます。

---

## リポジトリ構成

| パス | 役割 |
| --- | --- |
| `packages/cli/` | 依存ゼロのスタンドアロン **`wikiwiz`** npm CLI（core・runtime・UI・MCP・`mcp-app.js` を同梱） |
| `packages/dsh-plugin/` | DeepSeek Harness 向け依存ゼロのスタンドアロン **`wikiwiz-dsh-plugin`** パッケージ |
| `packages/vscode/` | オフラインで **`wikiwiz-vscode-1.2.0.vsix`** にパッケージされる汎用 Code-OSS 拡張機能 |
| `packages/core/` | ヘッドレスグラフパーサー、コンパイラ、Git オブジェクトリーダー、SQLite サイドカー、Harvester・Gardener (`private`) |
| `packages/runtime/` | ホスト非依存ランタイム、RPC サービス、6 つのプルファーストツール、クロスハーネスガードレール (`private`) |
| `packages/ui/` | DSH、VS Code Webview、`SEP-1865` MCP Apps で共有される可搬 `WikiWebShell` UI (`private`) |
| `packages/mcp/` | 依存ゼロの JSON-RPC 2.0 stdio MCP サーバーおよび `SEP-1865` MCP App バンドラー (`private`) |
| `PRIVACY.md` | ゼロテレメトリ・オフライン・受動アップデート確認の完全ポリシー |
| `CHANGELOG.md` | ユーザー向けリリース履歴とパッチノート |

---

## 開発

**Node.js `>= 22.16.0`** と **pnpm** が必要です：

```sh
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

すべてのテストは外部通信ゼロ・100% オフラインで実行されます。VS Code 用 `.vsix` もローカルでビルドする場合：

```sh
pnpm --filter @wikiwiz/vscode build
```

---

## ライセンス

**Apache License, Version 2.0** の下でライセンスされています。詳細は [`LICENSE`](LICENSE) および [`NOTICE`](NOTICE) をご覧ください。
