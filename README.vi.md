<!-- wikiwiz-readme-source-sha256: dec6e32763c498bc691143e9a9d5c1da1f498830c40a4309f4ad9999fc3fed1d -->
# WikiWiz by Wizmodget

[English](README.md) | [简体中文](README.zh-CN.md) | [हिन्दी](README.hi.md) | [Español](README.es.md) | [Français](README.fr.md) | [العربية](README.ar.md) | [Deutsch](README.de.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | **Tiếng Việt**

**Bộ nhớ tổ chức biên dịch trên nền Git và hàng rào bảo vệ AI kéo-khi-cần (*pull-first*) dành cho coding agent và trình soạn thảo.**

**Miễn phí 100% cục bộ · Paid Tier: None · Không tài khoản · Không đồng bộ đám mây · Không thu thập telemetry.**

WikiWiz chạy trực tiếp bên trong coding harness của bạn (lifecycle hook bản địa + máy chủ stdio MCP gọn nhẹ không gọi mạng), đi kèm giao diện trực quan tích hợp sẵn (tổng quan Home, trình soạn thảo Markdown trực quan, diff Trước/Sau trong Inbox và sơ đồ System flow) trên các host **Full Experience**, và chạy chế độ **Headless** (công cụ MCP + hàng rào bảo vệ, không kèm UI tích hợp) trên các CLI và harness ưu tiên agent. Mọi quyết định lâu dài, đặc tả, bất biến và cạm bẫy đã biết được lưu dưới dạng Markdown thuần (tách riêng khỏi mã nguồn hoặc nằm trong thư mục `wiki/` của repo), biên dịch thành chỉ mục SQLite cục bộ có thể xóa tạo lại (`.wikiwiz/*.sqlite`) và thực thi kiểm tra *pull-first* từ một mã nguồn cục bộ duy nhất.

### Dấu chân token & kiến trúc *Pull-First*

- **6 công cụ MCP chuẩn *pull-first*** (`wikiwiz_search`, `node_read`, `graph_impact`, `wikiwiz_check`, `wikiwiz_capture`, `proposals_submit`), cộng thêm trình mở tùy chọn `wikiwiz_open` MCP App (`7` công cụ hiển thị cho mô hình khi bật `--ui-apps`; `2` công cụ cầu nối UI RPC chỉ dành cho app được ẩn qua `visibility: ["app"]`).
- **Không nạp sẵn hàng loạt:** bản đồ Lượt 1 `<= 250` token qua MCP (`<= 350` trong DSH), kết quả tìm kiếm ~100 token, và đọc phân tầng (`L0` ~30 token, `L1` ~200 token) trước khi tải toàn văn Markdown `L2`.

### Hỗ trợ bản địa cơ sở tri thức 10 ngôn ngữ

WikiWiz hỗ trợ bản địa cho các kho dự án viết bằng **tiếng Anh, tiếng Trung giản thể (`zh-CN`), tiếng Hindi (`hi`), tiếng Tây Ban Nha (`es`), tiếng Pháp (`fr`), tiếng Ả Rập (`ar`), tiếng Đức (`de`), tiếng Nhật (`ja`), tiếng Hàn (`ko`) và tiếng Việt (`vi`)** mà không cần tokenizer bên ngoài hay di chuyển cơ sở dữ liệu:

- **Tìm kiếm toàn văn đa ngôn ngữ không đổi DDL:** lớp chiếu SQLite FTS5 tích hợp hỗ trợ tìm kiếm tiếng Việt cả **có dấu chính xác** (`định nghĩa dữ liệu tiếng Việt`) lẫn **không dấu** (`dinh nghia du lieu tieng Viet` → `định nghĩa dữ liệu tiếng Việt`, gồm cả `đ`/`Đ` và các nguyên âm chồng dấu), xử lý bigram CJK liền chữ và chuỗi pha trộn (`SQLite连接池`), giữ nguyên dấu kết hợp của tiếng Hindi (Devanagari) và tiếng Ả Rập, chuẩn hóa biến thể tiếng Ả Rập (Alef, Teh Marbuta, tashkeel), ghép cặp chữ Đức `ß`/umlaut (`Groesse`/`Uebersicht`/`Strasse`) và chữ ghép Pháp (`coeur` → `cœur`), đồng thời trích xuất đoạn trích gốc sạch sẽ.
- **An toàn bộ gõ IME, hiển thị RTL và AI theo ngôn ngữ dự án:** lớp bảo vệ `isComposing` ngăn tách đoạn hay gửi sớm khi gõ bộ gõ trong trình soạn thảo trực quan và Command Palette; văn bản tiếng Ả Rập tự động hiển thị từ phải sang trái (`dir="auto"`) trong khi khối mã và đường dẫn tệp giữ hướng từ trái sang phải (`dir="ltr"`); câu trả lời kèm trích dẫn, tóm tắt Home, bản nháp khởi tạo và tóm lược duyệt Inbox tự động khớp ngôn ngữ dự án với bộ đếm từ Unicode chính xác.

### So sánh WikiWiz với các giải pháp khác

| Hướng tiếp cận | Trạng thái tri thức & bàn giao | Tombstone & thay thế | Hàng rào `PreToolUse` | Diff Inbox & kiểm tra trôi lệch Sweeper | Cục bộ / Chi phí |
| --- | --- | --- | --- | --- | --- |
| **WikiWiz by Wizmodget** | Tách biệt đã phê duyệt và bản nháp, trạng thái bàn giao | Tích hợp (`superseded-by`, tombstones) | Hook bản địa + dự phòng MCP | Diff Trước/Sau + kiểm tra trôi lệch commit bằng Sweeper | **Miễn phí 100% cục bộ** (`Paid Tier: None`, Apache-2.0) |
| **Tệp phẳng `AGENTS.md` / `CLAUDE.md`** | Không có (một tệp phẳng) | Chỉ sửa thủ công | Không có (chỉ dựa vào prompt) | Không có | Miễn phí nhưng phình ngữ cảnh mỗi lượt |
| **MCP Markdown thuần** | Đổ nguyên tệp thô | Không có | Không có | Không có | Cục bộ, không quản trị hay kiểm tra trôi lệch |
| **MCP vector / bảng điều khiển cục bộ** | Các đoạn cắt phi cấu trúc | Không có | Không có | Tab trình duyệt riêng | Cục bộ, nhiều nhiễu vì thiếu bất biến đồ thị |
| **SaaS bộ nhớ đám mây** | Do nhà cung cấp quản lý | Tùy sản phẩm | Không có trong harness cục bộ | Bảng điều khiển đám mây | Trả phí, đồng bộ đám mây, bắt buộc tài khoản |
| **Confluence / Notion / Linear** | Tài liệu PM / ticket thủ công | Lưu trữ thủ công | Không có trong coding harness | Giao diện web bên ngoài | SaaS trả phí, tách rời Git cục bộ |

---

## Cam kết quyền riêng tư & chạy ngoại tuyến

**Không đồng bộ đám mây. Không thu thập telemetry.**

- **`wikiwiz mcp` và `wikiwiz hook` chạy 100% ngoại tuyến** với không một cuộc gọi mạng ra ngoài nào.
- **Không telemetry và không beacon `postinstall` trên npm.** Các gói phát hành không có phụ thuộc npm bên ngoài lúc chạy và không gọi mạng khi cài đặt.
- **Kiểm tra cập nhật thụ động tôn trọng quyền riêng tư (tắt được bất kỳ lúc nào).** Để thông báo phiên bản mới, giao diện WikiWiz và CLI tương tác chỉ kiểm tra siêu dữ liệu npm công khai (`GET https://registry.npmjs.org/wikiwiz/latest`) tối đa 4 giờ một lần, không gửi ID người dùng, tham số phiên bản hay dữ liệu dự án. Bạn có thể tắt trong **Settings → Updates** hoặc qua `WIKIWIZ_NO_UPDATE_CHECK=1`, `DO_NOT_TRACK=1`, `CI=true`, hay `WIKIWIZ_NO_TELEMETRY=1`.
- **Không thu thập dữ liệu nhạy cảm.** WikiWiz không bao giờ thu thập PII, địa chỉ IP, tên kho lưu trữ, đường dẫn tệp hay mã nguồn.
- **Tệp cục bộ `.wikiwiz/telemetry.sqlite` luôn ở lại trên máy bạn.** Đây là tệp SQLite cục bộ được gitignore trong workspace để ghi nhận độ phủ hàng rào và lượt chạy Sweeper cục bộ — không bao giờ rời khỏi máy.
- **Chỉ dùng số liệu phân phối thụ động.** Lượt tải và cài đặt chỉ đến từ bộ đếm công khai của các kho gói (npm, VS Code Marketplace, Open VSX, GitHub Releases/Traffic) và phân tích không cookie trên `wizmodget.com`.

Đọc toàn bộ chính sách tại [`PRIVACY.md`](PRIVACY.md).

---

## Bắt đầu nhanh

Yêu cầu **[Node.js](https://nodejs.org/en/download) `>= 22.16.0`** (khuyên dùng Node 24+ LTS; sử dụng `node:sqlite` kèm FTS5 tích hợp sẵn của Node — không phụ thuộc npm bên ngoài khi chạy).

```sh
npm install -g wikiwiz

# Kết nối công cụ MCP, Turn-1 skill và lifecycle hook vào harness của bạn:
# Full Experience (UI + MCP + hooks):
wikiwiz install antigravity   # Google Antigravity 2.0
wikiwiz install codex         # ChatGPT / Codex Desktop & CLI (không phải chatgpt.com)
wikiwiz install vscode        # VS Code (cài thêm tiện ích .vsix bên dưới)
# (Với DeepSeek Harness / DSH, hãy cài wikiwiz-dsh-plugin.)

# Headless (MCP + hooks, hoặc MCP + UI trong hội thoại không ghim thanh bên):
wikiwiz install claude-code     # Claude Code CLI (hooks + MCP + skill)
wikiwiz install claude-desktop  # Claude Desktop Chat & Code (MCP App UI trong chat; không phải claude.ai)
wikiwiz install cursor          # Grok Build Desktop, trước là Cursor (~/.cursor)
wikiwiz install grok-build      # Grok Build CLI/TUI (~/.grok)
wikiwiz install kiro            # AWS Kiro

# Kiểm tra ngoại tuyến cấu hình cục bộ, công cụ MCP, hook và độ phủ ghi nhận
# (sau đó khởi động lại ứng dụng host để tải WikiWiz):
wikiwiz doctor
```

> **Lưu ý:** Hãy cài `wikiwiz` toàn cục (`npm install -g wikiwiz`) thay vì chạy `wikiwiz install` qua bộ đệm tạm `npx` / `pnpm dlx` để cấu hình harness luôn trỏ tới đường dẫn thực thi ổn định.

### ChatGPT / Codex Desktop (`wikiwiz install codex`)

`wikiwiz install codex` cài đặt plugin WikiWiz cục bộ (`wikiwiz@wikiwiz-local`) vào `~/.codex` kèm các lifecycle hook và skill (Codex CLI tự động dùng chung máy chủ MCP của plugin và các hook trong terminal).

1. **Thoát hoàn toàn và mở lại** ứng dụng máy tính ChatGPT / Codex (`⌘Q` trên macOS).
2. Mở **More → WikiWiz** ở thanh bên trái (hoặc mở **WikiWiz** từ thẻ **Open** của bất kỳ hội thoại nào).
3. **Ghim lên thanh bên trái:** nhấp **More → Customize sidebar** và bật **WikiWiz** để luôn hiện cố định ở đầu thanh bên.

### Claude Desktop (`wikiwiz install claude-desktop`)

`wikiwiz install claude-desktop` thêm WikiWiz vào `claude_desktop_config.json` (giữ nguyên các tuỳ chọn và máy chủ MCP hiện có) với giao diện MCP App tương tác ngay trong hội thoại / khung bên và lối tắt trong menu `+`.

1. **Thoát hoàn toàn và mở lại** Claude Desktop (`⌘Q` trên macOS).
2. Trong bất kỳ hội thoại **Chat** hoặc **Code** nào, hãy yêu cầu Claude **"Open WikiWiz"** (hoặc chọn **`+` → Plugins → Open WikiWiz** / **Review WikiWiz Inbox**) và mở rộng thẻ để chuyển sang khung bên hoặc toàn màn hình. Mẹo: ghim một cuộc trò chuyện đang mở WikiWiz (**`···` → Pin**) để truy cập bằng 1 cú nhấp ngay đầu thanh bên của Claude.
3. *(Tuỳ chọn cho hook & chưng cất hội thoại Claude Code)* Chạy thêm `wikiwiz install claude-code`.

> **Lưu ý:** Claude Desktop hiện không cho phép ghim máy chủ stdio MCP cục bộ lên thanh bên trái, vì vậy nền tảng này vẫn nằm ngoài **Full Experience** dù hiển thị được giao diện WikiWiz trong hội thoại.

### Giao diện trong trình soạn thảo VS Code (`.vsix`)

Cài **`wizmodget.wikiwiz-vscode`** từ VS Code Marketplace, Open VSX hoặc tệp `.vsix` tại [GitHub Releases](https://github.com/wizmodget/wikiwiz/releases) để sử dụng thanh bên bản địa và không gian đọc toàn tab (`WikiWiz: Open Workspace` hoặc biểu tượng cuốn sách ở đầu thanh bên), trình soạn thảo WYSIWYG, duyệt đề xuất Inbox và đồ thị System flow trong **VS Code**.

> **Lưu ý phiên đầu tiên trên VS Code:** Nếu phiên agent đầu tiên ngay sau khi cài báo `MCP server "WikiWiz" is blocked by the managed policy`, hãy tải lại cửa sổ VS Code rồi mở phiên mới.

### Các harness hỗ trợ & ma trận tính năng

WikiWiz chia harness thành hai chế độ rõ ràng khớp nguyên văn với đầu ra `wikiwiz doctor`: **Full Experience** (UI tích hợp + công cụ MCP + hooks) và **Headless** (công cụ MCP + hooks, không có UI tích hợp). Khi host không cung cấp lifecycle hook bản địa hoặc định dạng hội thoại cục bộ, WikiWiz lùi về công cụ MCP và `SKILL.md` chuẩn một cách minh bạch. Nếu bạn dùng harness **Headless** và muốn dùng UI đọc/duyệt Inbox, hãy mở cùng dự án đó trong bất kỳ host Full Experience nào (Antigravity, ChatGPT / Codex Desktop, DSH hoặc VS Code) cho đến khi trình khởi chạy độc lập `wikiwiz open` ra mắt.

#### Full Experience (UI + MCP + Hooks)

| Harness | Cài đặt / Kết nối | Công cụ MCP | Ngữ cảnh Lượt 1 | Hàng rào trước sửa | Tự ghi nhận / Stop | Chưng cất hội thoại | UI bản địa |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Google Antigravity 2.0** (`antigravity`) | `wikiwiz install antigravity` | 6 công cụ MCP | Hook bản địa (`SessionStart`) | Hook bản địa (`PreToolUse`) | Hook bản địa (`Stop`) | Bộ chuyển đổi bản địa | MCP App UI (`SEP-1865`) |
| **ChatGPT / Codex (Desktop & CLI)** (`codex`) | `wikiwiz install codex` | 6 công cụ MCP | Hook bản địa (`SessionStart`) | Hook bản địa (`PreToolUse`) | Hook bản địa (`Stop` + `SessionEnd`) | Bộ chuyển đổi bản địa | MCP App UI (`SEP-1865` + OpenAI Extensions) |
| **DeepSeek Harness (DSH)** (`dsh`) | `wikiwiz-dsh-plugin` | Nội tiến trình (6 công cụ) | Hook bản địa (nội tiến trình) | Hook bản địa (nội tiến trình) | Hook bản địa (`turn/end`) | Bộ chuyển đổi bản địa | UI bản địa (thanh bên trái) |
| **VS Code (Copilot Agent Mode)** (`vscode`) | `wikiwiz install vscode` + `.vsix` | 6 công cụ MCP | Hook bản địa (`SessionStart`) | Hook bản địa (`PreToolUse`) | Hook bản địa (`Stop`) | Host không cung cấp | Tiện ích VS Code (`.vsix`) |

#### Headless (MCP + Hooks, hoặc MCP + UI trong hội thoại không ghim thanh bên)

| Harness | Cài đặt / Kết nối | Công cụ MCP | Ngữ cảnh Lượt 1 | Hàng rào trước sửa | Tự ghi nhận / Stop | Chưng cất hội thoại | UI bản địa |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Claude Code (CLI)** (`claude-code`) | `wikiwiz install claude-code` | 6 công cụ MCP | Hook bản địa (`SessionStart`) | Hook bản địa (`PreToolUse`) | Hook bản địa (`Stop` + `SessionEnd`) | Bộ chuyển đổi bản địa | Host không cung cấp |
| **Claude Desktop (Chat & Code)** (`claude-desktop`) | `wikiwiz install claude-desktop` | 6 công cụ MCP | Dự phòng MCP | Host không cung cấp | Dự phòng MCP | Host không cung cấp | MCP App UI (trong hội thoại / khung bên; không ghim thanh bên) |
| **Grok Build Desktop (trước là Cursor)** (`cursor`) | `wikiwiz install cursor` | 6 công cụ MCP | Hook bản địa (`sessionStart`) | Hook bản địa (`preToolUse` + `beforeShellExecution`) | Hook bản địa (`stop` + `sessionEnd`) | Bộ chuyển đổi bản địa (`CursorTranscriptAdapter`) | Host không cung cấp |
| **Grok Build CLI** (`grok-build`) | `wikiwiz install grok-build` | 6 công cụ MCP | Hook bản địa (`SessionStart`) | Hook bản địa (`PreToolUse`) | Dự phòng bằng Skill | Host không cung cấp | Host không cung cấp |
| **AWS Kiro** (`kiro`) | `wikiwiz install kiro` | 6 công cụ MCP | Dự phòng MCP | Hook bản địa (`PreToolUse`) | Hook bản địa (`AgentStop`) | Host không cung cấp | Host không cung cấp |

#### Mục tiêu chưa hỗ trợ & đã ngừng hỗ trợ

- **Chưa hỗ trợ trong `v1.2.x`:** phiên web/đám mây **`claude.ai`** *(hãy dùng **Claude Desktop** qua `wikiwiz install claude-desktop` hoặc **Claude Code CLI** qua `wikiwiz install claude-code` ở cục bộ)*, trang web **`chatgpt.com`** *(dùng **ChatGPT / Codex Desktop** qua `wikiwiz install codex` cho Full Experience)*, và các agent chỉ chạy trên đám mây không thể khởi chạy máy chủ stdio MCP cục bộ. Mọi trình khách MCP cục bộ khác vẫn có thể kết nối thủ công qua `wikiwiz mcp` (không hỗ trợ chính thức — không trình cài đặt, hook hay UI).
- **Mục tiêu CLI cũ đã ngừng hỗ trợ** *(giữ lại để tương thích ngược kèm cảnh báo; không hỗ trợ chính thức)*:
  - `windsurf` — **Devin** *(trước là Windsurf)*: chỉ ghi cấu hình cũ `~/.codeium/windsurf/`; chưa kiểm chứng với agent cục bộ bản địa của Devin Desktop.
  - `cline` — **Replit / Cline** *(trước là Cline, được Replit mua lại tháng 12/2026)*: chỉ ghi cấu hình Cline BYOK cũ; không cấu hình Agent đám mây của Replit.
- **Đã gỡ bỏ:** **Roo Code** (ngừng hoạt động tháng 5/2026).

> Chạy `wikiwiz doctor` (hoặc `wikiwiz doctor --json`) bất kỳ lúc nào để kiểm toán tệp cấu hình cục bộ và xem `capabilityMatrix` ngoại tuyến (`networkCalls: 0`). Vì `doctor` chạy ngoại tuyến, hãy luôn khởi động lại ứng dụng host để xác nhận WikiWiz đã được nạp.

---

## Các lệnh CLI chính

```sh
wikiwiz verify [--worktree | --ref <git-ref>] [--json]   # Kiểm tra đồ thị ngoại tuyến dưới 1 giây
wikiwiz index [--worktree | --ref <git-ref>] [--json]    # Tạo lại chỉ mục .wikiwiz/*.sqlite cục bộ
wikiwiz compile --scope <selector> [--budget <tokens>]   # Biên dịch ContextPack tất định theo phạm vi
wikiwiz sweep [--if-dirty | --all-registered] [--json]   # Kiểm tra Sweeper đầy đủ (bản ghi, commit, độ lệch)
wikiwiz mcp [--ui-apps] [--workspace <path>]             # Máy chủ stdio MCP JSON-RPC 2.0 không gọi mạng
wikiwiz hook <session-start|pre-tool-use|post-tool-use|stop> --harness <name>
wikiwiz install <harness> [--dry-run] [--json]           # Gắn MCP, skills và hooks ở phạm vi người dùng
wikiwiz doctor [--json]                                  # Kiểm toán cài đặt & 7 trụ cột ngoại tuyến
wikiwiz sync                                             # Commit Git cô lập chỉ gồm wiki/
wikiwiz workspace add <path> [--name <label>]            # Đăng ký workspace trong ~/.wikiwiz/registry.json
wikiwiz workspace rename <path-or-id> --name <label>     # Đổi tên hiển thị của workspace đã đăng ký
wikiwiz workspace remove <path>                          # Hủy đăng ký workspace (không bao giờ xóa tệp)
wikiwiz update [--check | --apply]                       # Kiểm tra cập nhật hoặc nâng cấp toàn cục
```

---

## Gỡ cài đặt

```sh
npm uninstall -g wikiwiz
```

- **Tiện ích trình soạn thảo & DSH:** Gỡ **`wizmodget.wikiwiz-vscode`** trong VS Code Extensions hoặc gỡ **`wikiwiz-dsh-plugin`** trong DeepSeek Harness nếu đã cài.
- **Cấu hình harness:** Xóa các mục máy chủ MCP, hook và skill do `wikiwiz install` ghi trong thư mục cấu hình harness (ví dụ `~/.gemini/config/plugins/wikiwiz`, `~/.claude.json` & `~/.claude/settings.json`, `~/.codex/`, `~/.cursor/`, `~/.grok/`, `~/.kiro/`, hoặc `mcp.json` người dùng của VS Code & `~/.copilot/`), sau đó khởi động lại host.
- **Tệp cục bộ luôn an toàn:** Gỡ cài đặt không bao giờ xóa tài liệu Markdown của bạn (`wiki/` hoặc `~/.wikiwiz/vaults/`). Bạn có thể xóa các chỉ mục tạm (`.wikiwiz/*.sqlite`) và `~/.wikiwiz/` bất cứ lúc nào nếu không dùng nữa.

---

## Cấu trúc kho mã nguồn

| Đường dẫn | Vai trò |
| --- | --- |
| `packages/cli/` | CLI npm độc lập không phụ thuộc **`wikiwiz`** (đóng gói core, runtime, UI, MCP và `mcp-app.js`) |
| `packages/dsh-plugin/` | Gói độc lập không phụ thuộc **`wikiwiz-dsh-plugin`** dành cho DeepSeek Harness |
| `packages/vscode/` | Tiện ích Code-OSS đa nền tảng đóng gói ngoại tuyến thành **`wikiwiz-vscode-1.2.0.vsix`** |
| `packages/core/` | Trình phân tích đồ thị headless, trình biên dịch, trình đọc Git, SQLite sidecar, Harvester & Gardener (`private`) |
| `packages/runtime/` | Runtime trung lập theo host, dịch vụ RPC, 6 công cụ *pull-first* và hàng rào liên harness (`private`) |
| `packages/ui/` | Giao diện di động `WikiWebShell` dùng chung cho DSH, VS Code webview và `SEP-1865` MCP Apps (`private`) |
| `packages/mcp/` | Máy chủ stdio MCP JSON-RPC 2.0 không phụ thuộc và trình đóng gói `SEP-1865` MCP App (`private`) |
| `PRIVACY.md` | Toàn văn chính sách không telemetry, ngoại tuyến và kiểm tra cập nhật thụ động |
| `CHANGELOG.md` | Lịch sử phát hành và ghi chú thay đổi cho người dùng |

---

## Phát triển

Yêu cầu **Node.js `>= 22.16.0`** và **pnpm**:

```sh
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

Mọi bài kiểm thử đều chạy 100% ngoại tuyến không gọi mạng. Để đóng gói thêm `.vsix` cho VS Code tại máy:

```sh
pnpm --filter @wikiwiz/vscode build
```

---

## Giấy phép

Phát hành theo giấy phép **Apache License, Version 2.0** — xem [`LICENSE`](LICENSE) và [`NOTICE`](NOTICE).
