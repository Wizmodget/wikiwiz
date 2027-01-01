<!-- wikiwiz-readme-source-sha256: dec6e32763c498bc691143e9a9d5c1da1f498830c40a4309f4ad9999fc3fed1d -->
# WikiWiz by Wizmodget

[English](README.md) | [简体中文](README.zh-CN.md) | [हिन्दी](README.hi.md) | [Español](README.es.md) | [Français](README.fr.md) | [العربية](README.ar.md) | [Deutsch](README.de.md) | [日本語](README.ja.md) | **한국어** | [Tiếng Việt](README.vi.md)

**코딩 에이전트와 에디터를 위한 Git 기반 컴파일형 조직 메모리 및 풀-퍼스트(Pull-First) AI 가드레일.**

**로컬 100% 무료 · Paid Tier: None · 계정 불필요 · 클라우드 동기화 없음 · 텔레메트리 제로.**

WikiWiz는 코딩 하네스 내부에서 직접 실행되며(네이티브 라이프사이클 훅 + 네트워크 통신이 없는 경량 stdio MCP 서버), **Full Experience** 호스트에서는 네이티브 내장 UI(Home 개요, 비주얼 Markdown 에디터, Inbox Before/After Diff, System flow 맵)를 제공합니다. CLI 및 에이전트 중심 하네스에서는 **Headless** 모드(MCP 도구 + 가드레일, 내장 UI 없음)로 동작합니다. 주요 의사결정, 명세, 불변 규칙, 알려진 함정을 순수 Markdown으로 저장(프로젝트 파일과 분리하거나 저장소 내 `wiki/` 폴더에 보관)하고, 언제든 재생성 가능한 로컬 SQLite 인덱스(`.wikiwiz/*.sqlite`)로 컴파일해 단일 로컬 코드베이스에서 풀-퍼스트 가드레일을 적용합니다.

### 토큰 효율 및 풀-퍼스트 아키텍처

- **6개의 표준 풀-퍼스트 MCP 도구**(`wikiwiz_search`, `node_read`, `graph_impact`, `wikiwiz_check`, `wikiwiz_capture`, `proposals_submit`)와 선택적 `wikiwiz_open` MCP App 런처(`--ui-apps` 사용 시 모델 노출 도구 `7`개, 앱 전용 UI RPC 브리지 도구 `2`개는 `visibility: ["app"]`로 숨김).
- **대량 프리로딩 없음:** MCP 기준 1턴 맵 `<= 250` 토큰(DSH에서는 `<= 350`), 검색 히트 약 100 토큰, 전체 `L2` Markdown을 읽기 전 단계적 조회(`L0` 약 30 토큰, `L1` 약 200 토큰).

### 10개 언어 지식 베이스 네이티브 지원

WikiWiz는 별도 토크나이저 의존성이나 데이터베이스 마이그레이션 없이 **영어, 중국어 간체(`zh-CN`), 힌디어(`hi`), 스페인어(`es`), 프랑스어(`fr`), 아랍어(`ar`), 독일어(`de`), 일본어(`ja`), 한국어(`ko`), 베트남어(`vi`)** 로 작성된 저장소를 네이티브로 지원합니다:

- **Zero-DDL 다국어 전문 검색:** 내장 SQLite FTS5 프로젝션이 한국어 조사 결합 어절(`데이터베이스를` ↔ `데이터베이스`)과 띄어쓰기 없는 CJK 바이그램·혼합어(`SQLite连接池`)를 검색하며, 힌디어(데바나가리) 및 아랍어 결합 기호 보존, 아랍어 알리프/타 마르부타/모음 기호 정규화, 성조 없는 베트남어(`dinh nghia du lieu` → `định nghĩa dữ liệu`), 독일어 `ß`/움라우트(`Groesse`/`Uebersicht`/`Strasse`), 프랑스어 합자(`coeur` → `cœur`)까지 원문 그대로의 깔끔한 스니펫으로 매칭합니다.
- **IME 입력 보호, RTL 읽기 및 프로젝트 언어 맞춤 AI:** 비주얼 에디터와 Command Palette 전반의 `isComposing` 가드가 한글/CJK IME 조합 중 의도치 않은 줄바꿈이나 조기 제출을 방지합니다. 아랍어 본문은 오른쪽에서 왼쪽(`dir="auto"`), 코드 블록과 파일 경로는 왼쪽에서 오른쪽(`dir="ltr"`)으로 표시되며, 인용 답변·Home 요약·온보딩 초안·리뷰 브리프가 프로젝트 언어에 자동 대응하고 모든 Unicode 문자 체계에서 Home 단어 예산을 정확히 계산합니다.

### 기존 방식과의 비교

| 방식 | 상태 및 배포 단계 관리 | 폐기 표식(Tombstone) 및 대체 | `PreToolUse` 가드레일 | Inbox Diff 및 Sweeper 감사 | 로컬 우선 / 가격 |
| --- | --- | --- | --- | --- | --- |
| **WikiWiz by Wizmodget** | 승인/초안 구분 및 배포 상태 추적 | 내장(`superseded-by`, Tombstone) | 네이티브 훅 + MCP 폴백 | Before/After Diff + 커밋 기반 드리프트 감사 | **로컬 100% 무료**(`Paid Tier: None`, Apache-2.0) |
| **단일 `AGENTS.md` / `CLAUDE.md`** | 없음(단일 플랫 파일) | 수동 편집만 가능 | 없음(프롬프트 의존) | 없음 | 무료지만 매 턴 컨텍스트 비대화 |
| **단순 Markdown MCP** | 원본 파일 통째로 전달 | 없음 | 없음 | 없음 | 로컬이지만 거버넌스·드리프트 감사 부재 |
| **로컬 벡터 / 대시보드 MCP** | 비구조화 청크 | 없음 | 없음 | 별도 브라우저 탭 | 로컬이지만 그래프 불변성 없이 노이즈 높음 |
| **호스팅 메모리 SaaS** | 벤더 관리 | 제품별 상이 | 로컬 하네스 미지원 | 클라우드 대시보드 | 유료 플랜, 클라우드 동기화, 계정 필수 |
| **Confluence / Notion / Linear** | 사람용 PM 문서 / 티켓 | 수동 보관 | 코딩 하네스 미지원 | 외부 웹 UI | 유료 SaaS, 로컬 Git과 분리 |

---

## 개인정보 보호 및 오프라인 보장

**클라우드 동기화 없음. 텔레메트리 제로.**

- **`wikiwiz mcp`와 `wikiwiz hook`은 100% 오프라인으로 실행**되며 외부 네트워크 호출을 전혀 하지 않습니다.
- **텔레메트리 제로 및 npm `postinstall` 비컨 제로.** 배포 패키지는 런타임 외부 npm 의존성과 설치 시점 네트워크 콜백이 전혀 없습니다.
- **개인정보를 존중하는 수동적 업데이트 확인(비활성화 가능).** 새 버전 안내를 위해 WikiWiz UI와 대화형 CLI는 최대 4시간마다 한 번 공개 npm 메타데이터(`GET https://registry.npmjs.org/wikiwiz/latest`)만 조회하며 사용자 ID, 버전 파라미터, 워크스페이스 데이터를 전혀 전송하지 않습니다. **Settings → Updates** 또는 `WIKIWIZ_NO_UPDATE_CHECK=1`, `DO_NOT_TRACK=1`, `CI=true`, `WIKIWIZ_NO_TELEMETRY=1`로 언제든 끌 수 있습니다.
- **민감한 데이터 무수집.** PII, IP 주소, 저장소 이름, 파일 경로, 소스 코드를 절대 수집하지 않습니다.
- **로컬 `.wikiwiz/telemetry.sqlite`는 기기 내부에만 보관.** 워크스페이스 내 gitignore 대상 로컬 SQLite 파일로 세션 가드레일 커버리지와 로컬 Sweeper 실행 기록만 저장하며 기기 밖으로 전송되지 않습니다.
- **수동적 공개 배포 지표만 사용.** 다운로드 수는 공개 레지스트리 카운터(npm, VS Code Marketplace, Open VSX, GitHub Releases/Traffic)와 `wizmodget.com`의 쿠키리스 분석에만 의존합니다.

전체 정책은 [`PRIVACY.md`](PRIVACY.md)에서 확인하세요.

---

## 빠른 시작

**[Node.js](https://nodejs.org/en/download) `>= 22.16.0`** 이 필요합니다(Node 24+ LTS 권장; Node 내장 `node:sqlite` + FTS5 사용, 외부 런타임 npm 의존성 제로).

```sh
npm install -g wikiwiz

# 하네스에 WikiWiz MCP 도구, Turn-1 스킬, 라이프사이클 훅 연결:
# Full Experience (UI + MCP + 훅):
wikiwiz install antigravity   # Google Antigravity 2.0
wikiwiz install codex         # ChatGPT / Codex Desktop & CLI (chatgpt.com 제외)
wikiwiz install vscode        # VS Code (아래 .vsix 확장도 함께 설치)
# (DeepSeek Harness / DSH는 wikiwiz-dsh-plugin을 설치하세요.)

# Headless (MCP + 훅, 또는 사이드바 고정 없는 대화창 내 UI):
wikiwiz install claude-code     # Claude Code CLI (훅 + MCP + 스킬)
wikiwiz install claude-desktop  # Claude Desktop Chat & Code (대화창 내 MCP App UI; claude.ai 제외)
wikiwiz install cursor          # Grok Build Desktop, 구 Cursor (~/.cursor)
wikiwiz install grok-build      # Grok Build CLI/TUI (~/.grok)
wikiwiz install kiro            # AWS Kiro

# 로컬 설정 연결, MCP 도구, 훅, 캡처 커버리지를 오프라인 검증
# (이후 대상 호스트를 재시작해 WikiWiz를 불러오세요):
wikiwiz doctor
```

> **참고:** 일회성 `npx` / `pnpm dlx` 캐시 대신 전역 설치(`npm install -g wikiwiz`)를 사용하면 하네스 설정이 안정적인 실행 경로를 가리킵니다.

### ChatGPT / Codex Desktop (`wikiwiz install codex`)

`wikiwiz install codex`는 `~/.codex`에 로컬 WikiWiz 플러그인(`wikiwiz@wikiwiz-local`)과 라이프사이클 훅·스킬을 설치합니다(Codex CLI도 터미널에서 동일한 플러그인 MCP 서버와 훅을 공유합니다).

1. ChatGPT / Codex 데스크톱 앱을 **완전히 종료한 뒤 다시 실행**하세요(macOS는 `⌘Q`).
2. 왼쪽 사이드바의 **More → WikiWiz**에서 열거나, 대화 스레드의 **Open** 탭에서 **WikiWiz**를 열 수 있습니다.
3. **왼쪽 사이드바에 고정:** **More → Customize sidebar**를 클릭해 **WikiWiz**를 켜면 최상단에 고정됩니다.

### Claude Desktop (`wikiwiz install claude-desktop`)

`wikiwiz install claude-desktop`은 기존 환경설정과 MCP 서버를 보존하면서 `claude_desktop_config.json`에 WikiWiz를 추가하고, 대화창/사이드 패널 MCP App UI와 `+` 메뉴 바로가기를 제공합니다.

1. Claude Desktop을 **완전히 종료한 뒤 다시 실행**하세요(macOS는 `⌘Q`).
2. **Chat** 또는 **Code** 대화에서 Claude에게 **"Open WikiWiz"**를 요청(또는 **`+` → Plugins → Open WikiWiz** / **Review WikiWiz Inbox** 선택)하고 카드를 확장해 사이드 패널이나 전체 화면으로 전환하세요. 팁: WikiWiz가 열린 대화를 고정(**`···` → Pin**)하면 Claude 사이드바 상단에서 한 번의 클릭으로 바로 열 수 있습니다.
3. *(선택: Claude Code 훅 및 대화 로그 추출)* `wikiwiz install claude-code`도 함께 실행하세요.

> **참고:** Claude Desktop은 현재 로컬 stdio MCP 서버의 왼쪽 사이드바 고정을 지원하지 않으므로, 대화창 내 UI를 제공하더라도 **Full Experience**에는 포함되지 않습니다.

### VS Code 에디터 UI (`.vsix`)

VS Code Marketplace, Open VSX 또는 [GitHub Releases](https://github.com/wizmodget/wikiwiz/releases)의 `.vsix`에서 **`wizmodget.wikiwiz-vscode`** 를 설치하면 **VS Code** 에서 네이티브 사이드바와 전체 탭 읽기 워크스페이스(`WikiWiz: Open Workspace` 또는 사이드바 상단 책 아이콘), WYSIWYG 에디터, Inbox 제안 리뷰, System flow 그래프를 사용할 수 있습니다.

> **VS Code 첫 세션 안내:** 설치 직후 첫 에이전트 세션에서 `MCP server "WikiWiz" is blocked by the managed policy`가 표시되면 VS Code 창을 다시 로드한 뒤 새 세션을 시작하세요.

### 지원 하네스 및 기능 매트릭스

WikiWiz는 `wikiwiz doctor`가 보고하는 그대로 하네스를 **Full Experience**(내장 UI + MCP 도구 + 훅)와 **Headless**(MCP 도구 + 훅, 내장 UI 없음) 두 모드로 구분합니다. 호스트가 네이티브 라이프사이클 훅이나 로컬 대화 로그를 제공하지 않으면 MCP 도구와 표준 `SKILL.md`로 투명하게 폴백합니다. **Headless** 하네스를 사용하면서 시각적 읽기·Inbox UI가 필요할 때는 단독 `wikiwiz open` 런처 출시 전까지 같은 프로젝트를 Full Experience 호스트(Antigravity, ChatGPT / Codex Desktop, DSH, VS Code)에서 열면 그대로 공유됩니다.

#### Full Experience (UI + MCP + 훅)

| 하네스 | 설치 / 연결 | MCP 도구 | Turn-1 컨텍스트 | 편집 전 가드레일 | 자동 캡처 / Stop | 대화 로그 추출 | 네이티브 UI |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Google Antigravity 2.0** (`antigravity`) | `wikiwiz install antigravity` | 6개 MCP 도구 | 네이티브 훅 (`SessionStart`) | 네이티브 훅 (`PreToolUse`) | 네이티브 훅 (`Stop`) | 네이티브 어댑터 | MCP App UI (`SEP-1865`) |
| **ChatGPT / Codex (Desktop & CLI)** (`codex`) | `wikiwiz install codex` | 6개 MCP 도구 | 네이티브 훅 (`SessionStart`) | 네이티브 훅 (`PreToolUse`) | 네이티브 훅 (`Stop` + `SessionEnd`) | 네이티브 어댑터 | MCP App UI (`SEP-1865` + OpenAI Extensions) |
| **DeepSeek Harness (DSH)** (`dsh`) | `wikiwiz-dsh-plugin` | 인프로세스 (6개 도구) | 네이티브 훅 (인프로세스) | 네이티브 훅 (인프로세스) | 네이티브 훅 (`turn/end`) | 네이티브 어댑터 | 네이티브 UI (좌측 사이드바) |
| **VS Code (Copilot Agent Mode)** (`vscode`) | `wikiwiz install vscode` + `.vsix` | 6개 MCP 도구 | 네이티브 훅 (`SessionStart`) | 네이티브 훅 (`PreToolUse`) | 네이티브 훅 (`Stop`) | 호스트 미제공 | VS Code 확장 (`.vsix`) |

#### Headless (MCP + 훅, 또는 사이드바 고정 없는 대화창 내 UI)

| 하네스 | 설치 / 연결 | MCP 도구 | Turn-1 컨텍스트 | 편집 전 가드레일 | 자동 캡처 / Stop | 대화 로그 추출 | 네이티브 UI |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Claude Code (CLI)** (`claude-code`) | `wikiwiz install claude-code` | 6개 MCP 도구 | 네이티브 훅 (`SessionStart`) | 네이티브 훅 (`PreToolUse`) | 네이티브 훅 (`Stop` + `SessionEnd`) | 네이티브 어댑터 | 호스트 미제공 |
| **Claude Desktop (Chat & Code)** (`claude-desktop`) | `wikiwiz install claude-desktop` | 6개 MCP 도구 | MCP 폴백 | 호스트 미제공 | MCP 폴백 | 호스트 미제공 | MCP App UI (대화창 / 사이드 패널; 사이드바 고정 불가) |
| **Grok Build Desktop (구 Cursor)** (`cursor`) | `wikiwiz install cursor` | 6개 MCP 도구 | 네이티브 훅 (`sessionStart`) | 네이티브 훅 (`preToolUse` + `beforeShellExecution`) | 네이티브 훅 (`stop` + `sessionEnd`) | 네이티브 어댑터 (`CursorTranscriptAdapter`) | 호스트 미제공 |
| **Grok Build CLI** (`grok-build`) | `wikiwiz install grok-build` | 6개 MCP 도구 | 네이티브 훅 (`SessionStart`) | 네이티브 훅 (`PreToolUse`) | 스킬 폴백 | 호스트 미제공 | 호스트 미제공 |
| **AWS Kiro** (`kiro`) | `wikiwiz install kiro` | 6개 MCP 도구 | MCP 폴백 | 네이티브 훅 (`PreToolUse`) | 네이티브 훅 (`AgentStop`) | 호스트 미제공 | 호스트 미제공 |

#### 미지원 및 지원 중단 대상

- **`v1.2.x` 미지원:** **`claude.ai`** 웹/클라우드 세션*(로컬에서는 `wikiwiz install claude-desktop`으로 **Claude Desktop** 또는 `wikiwiz install claude-code`로 **Claude Code CLI** 사용)*, **`chatgpt.com`** 웹*(Full Experience는 `wikiwiz install codex`로 **ChatGPT / Codex Desktop** 사용)*, 로컬 stdio MCP 서버를 실행할 수 없는 클라우드 전용 에이전트. 기타 로컬 MCP 클라이언트는 `wikiwiz mcp`로 수동 연결할 수 있습니다(공식 미지원: 설치기·훅·UI 없음).
- **지원 중단된 레거시 CLI 대상***(하위 호환을 위해 경고와 함께 유지, 공식 미지원)*:
  - `windsurf` — **Devin***(구 Windsurf)*: 레거시 `~/.codeium/windsurf/` 설정만 기록하며 Devin Desktop 네이티브 로컬 에이전트에서는 검증되지 않았습니다.
  - `cline` — **Replit / Cline***(구 Cline, 2026년 12월 Replit 인수)*: 레거시 Cline BYOK 설정만 기록하며 Replit 호스팅 Agent는 구성하지 않습니다.
- **제거됨:** **Roo Code** (2026년 5월 서비스 종료).

> 언제든 `wikiwiz doctor`(또는 `wikiwiz doctor --json`)를 실행해 로컬 설정 파일과 `capabilityMatrix`를 오프라인으로 점검(`networkCalls: 0`)하세요. 오프라인 검사이므로 설치 후에는 반드시 대상 호스트를 재시작해 WikiWiz 로딩을 확인해야 합니다.

---

## 주요 CLI 명령어

```sh
wikiwiz verify [--worktree | --ref <git-ref>] [--json]   # 1초 미만 오프라인 그래프 검증
wikiwiz index [--worktree | --ref <git-ref>] [--json]    # 재생성 가능한 .wikiwiz/*.sqlite 사이드카 재구축
wikiwiz compile --scope <selector> [--budget <tokens>]   # 결정론적 스코프 기반 ContextPack 컴파일
wikiwiz sweep [--if-dirty | --all-registered] [--json]   # 전체 Sweeper 감사(대화 기록, 커밋, 드리프트)
wikiwiz mcp [--ui-apps] [--workspace <path>]             # 네트워크 호출 제로 stdio MCP JSON-RPC 2.0 서버
wikiwiz hook <session-start|pre-tool-use|post-tool-use|stop> --harness <name>
wikiwiz install <harness> [--dry-run] [--json]           # 사용자 스코프에 MCP, 스킬, 훅 연결
wikiwiz doctor [--json]                                  # 오프라인 설치 및 7대 핵심 축 감사
wikiwiz sync                                             # 격리 인덱스를 통한 wiki/ 전용 Git 커밋
wikiwiz workspace add <path> [--name <label>]            # ~/.wikiwiz/registry.json에 워크스페이스 등록
wikiwiz workspace rename <path-or-id> --name <label>     # 등록된 워크스페이스 표시 이름 변경
wikiwiz workspace remove <path>                          # 워크스페이스 등록 해제(파일 삭제 없음)
wikiwiz update [--check | --apply]                       # 업데이트 확인 또는 전역 업그레이드 적용
```

---

## 제거 (Uninstall)

```sh
npm uninstall -g wikiwiz
```

- **에디터 및 DSH 플러그인:** 설치한 경우 VS Code 확장에서 **`wizmodget.wikiwiz-vscode`** 를 제거하거나 DeepSeek Harness에서 **`wikiwiz-dsh-plugin`** 을 제거하세요.
- **하네스 설정 정리:** `wikiwiz install`이 하네스 설정 디렉터리(예: `~/.gemini/config/plugins/wikiwiz`, `~/.claude.json` 및 `~/.claude/settings.json`, `~/.codex/`, `~/.cursor/`, `~/.grok/`, `~/.kiro/`, 또는 VS Code 사용자 `mcp.json` 및 `~/.copilot/`)에 추가한 `wikiwiz` MCP 서버·훅·스킬 항목을 삭제한 뒤 호스트를 재시작하세요.
- **로컬 문서는 안전하게 유지:** 제거해도 순수 Markdown 문서(`wiki/` 또는 `~/.wikiwiz/vaults/`)는 절대 삭제되지 않습니다. 필요 없을 때 재생성 가능한 로컬 인덱스(`.wikiwiz/*.sqlite`)와 `~/.wikiwiz/`만 직접 삭제하면 됩니다.

---

## 저장소 구조

| 경로 | 역할 |
| --- | --- |
| `packages/cli/` | 의존성 제로의 독립형 **`wikiwiz`** npm CLI(core, runtime, UI, MCP, `mcp-app.js` 번들 포함) |
| `packages/dsh-plugin/` | DeepSeek Harness용 의존성 제로 독립형 **`wikiwiz-dsh-plugin`** 패키지 |
| `packages/vscode/` | **`wikiwiz-vscode-1.2.0.vsix`** 로 오프라인 패키징되는 범용 Code-OSS 확장 |
| `packages/core/` | 헤드리스 그래프 파서, 컴파일러, Git 객체 리더, SQLite 사이드카, Harvester & Gardener (`private`) |
| `packages/runtime/` | 호스트 중립 워크스페이스 런타임, RPC 서비스, 6개 풀-퍼스트 도구, 크로스 하네스 가드레일 (`private`) |
| `packages/ui/` | DSH, VS Code 웹뷰, `SEP-1865` MCP Apps가 공유하는 이식형 `WikiWebShell` UI (`private`) |
| `packages/mcp/` | 의존성 제로 JSON-RPC 2.0 stdio MCP 서버 및 `SEP-1865` MCP App 번들러 (`private`) |
| `PRIVACY.md` | 전체 제로 텔레메트리, 오프라인 및 수동적 업데이트 확인 정책 |
| `CHANGELOG.md` | 사용자용 릴리스 이력 및 패치 노트 |

---

## 개발

**Node.js `>= 22.16.0`** 및 **pnpm** 이 필요합니다:

```sh
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

모든 테스트는 네트워크 호출 없이 100% 오프라인으로 실행됩니다. VS Code `.vsix`도 로컬에서 패키징하려면:

```sh
pnpm --filter @wikiwiz/vscode build
```

---

## 라이선스

**Apache License, Version 2.0** 에 따라 배포됩니다 — [`LICENSE`](LICENSE) 및 [`NOTICE`](NOTICE)를 확인하세요.
