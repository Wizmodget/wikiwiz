<!-- wikiwiz-readme-source-sha256: dec6e32763c498bc691143e9a9d5c1da1f498830c40a4309f4ad9999fc3fed1d -->
# WikiWiz by Wizmodget

[English](README.md) | [简体中文](README.zh-CN.md) | [हिन्दी](README.hi.md) | [Español](README.es.md) | [Français](README.fr.md) | [العربية](README.ar.md) | **Deutsch** | [日本語](README.ja.md) | [한국어](README.ko.md) | [Tiếng Việt](README.vi.md)

**Kompiliertes, Git-basiertes Organisationswissen und *Pull-First*-KI-Leitplanken für Coding-Agents und Editoren.**

**Lokal 100 % kostenlos · Paid Tier: None · Keine Konten · Keine Cloud-Synchronisation · Null Telemetrie.**

WikiWiz läuft direkt in deinem Coding-Harness (native Lifecycle-Hooks + kompakter stdio-MCP-Server ohne Netzwerkzugriff) mit nativer eingebetteter Benutzeroberfläche (Home-Übersicht, visueller Markdown-Editor, Inbox-Vorher/Nachher-Diffs und System-flow-Karte) auf **Full-Experience**-Hosts sowie im **Headless**-Modus (MCP-Tools + Guardrails ohne eingebaute UI) in CLIs und Agent-first-Harnesses. Dauerhafte Entscheidungen, Spezifikationen, Invarianten und bekannte Stolpersteine liegen als reines Markdown (getrennt von deinen Projektdateien oder im `wiki/`-Ordner deines Repos), werden lokal in jederzeit neu erstellbare SQLite-Indizes (`.wikiwiz/*.sqlite`) kompiliert und setzen *Pull-First*-Guardrails aus einer einzigen lokalen Codebasis durch.

### Token-Footprint & *Pull-First*-Architektur

- **6 kanonische *Pull-First*-MCP-Tools** (`wikiwiz_search`, `node_read`, `graph_impact`, `wikiwiz_check`, `wikiwiz_capture`, `proposals_submit`) sowie der optionale `wikiwiz_open` MCP-App-Launcher (`7` modellseitige Tools mit `--ui-apps`; `2` App-interne UI-RPC-Bridge-Tools sind per `visibility: ["app"]` ausgeblendet).
- **Kein Massen-Preloading:** `<= 250`-Token-Turn-1-Karte über MCP (`<= 350` in DSH), ~100-Token-Suchtreffer und gestaffelte Lesezugriffe (`L0` ~30 Tokens, `L1` ~200 Tokens), bevor vollständiges `L2`-Markdown geladen wird.

### Native 10-Sprachen-Unterstützung für Wissensdatenbanken

WikiWiz arbeitet nativ mit Repositories auf **Englisch, vereinfachtem Chinesisch (`zh-CN`), Hindi (`hi`), Spanisch (`es`), Französisch (`fr`), Arabisch (`ar`), Deutsch (`de`), Japanisch (`ja`), Koreanisch (`ko`) und Vietnamesisch (`vi`)** – ganz ohne externe Tokenizer-Abhängigkeiten oder Datenbank-Migrationen:

- **Zero-DDL mehrsprachige Volltextsuche:** Die integrierte SQLite-FTS5-Projektion unterstützt deutsche `ß`/Umlaut-Digraphen (`Groesse`/`Grosse` ↔ `Größe`, `Uebersicht` ↔ `Übersicht`, `Strasse` ↔ `Straße`), französische Ligaturen (`coeur` → `cœur`), unakzentuiertes Vietnamesisch (`dinh nghia du lieu` → `định nghĩa dữ liệu`), CJK-Bigramme ohne Leerzeichen sowie gemischte Begriffe (`SQLite连接池`), bewahrt Hindi- und Arabisch-Kombinationszeichen und normalisiert arabische Alef-/Teh-Marbuta-/Tashkeel-Varianten – mit sauberen Original-Snippets.
- **IME-Sicherheit, RTL-Lesemodus & KI in deiner Projektsprache:** `isComposing`-Schutzmechanismen verhindern versehentliche Umbrüche oder verfrühtes Absenden im visuellen Editor und in der Command Palette; arabischer Fließtext wird von rechts nach links (`dir="auto"`) dargestellt, während Codeblöcke und Dateipfade links-nach-rechts (`dir="ltr"`) bleiben; belegte Antworten, Home-Zusammenfassungen, Onboarding-Entwürfe und Review-Briefs passen sich automatisch der Projektsprache an und zählen Home-Wortbudgets präzise über alle Unicode-Schriften.

### Vergleich mit anderen Ansätzen

| Ansatz | Epistemischer Status & Lieferstand | Tombstones & Ersetzung | `PreToolUse`-Guardrails | Inbox-Diffs & Sweeper-Drift | Local-First / Preis |
| --- | --- | --- | --- | --- | --- |
| **WikiWiz by Wizmodget** | Ratifiziert vs. Entwurf, Lieferstatus | Eingebaut (`superseded-by`, Tombstones) | Native Hooks + MCP-Fallback | Vorher/Nachher-Diffs + Sweeper-Commit-Drift-Audits | **Lokal 100 % kostenlos** (`Paid Tier: None`, Apache-2.0) |
| **Flache `AGENTS.md` / `CLAUDE.md`** | Keiner (eine flache Datei) | Nur manuelle Bearbeitung | Keine (nur Prompt) | Keine | Kostenlos, aber Kontext wächst jeden Turn |
| **Reine Markdown-MCPs** | Ungefilterte Datei-Dumps | Keine | Keine | Keine | Lokal, keine Governance oder Drift-Prüfung |
| **Lokale Vektor- / Dashboard-MCPs** | Unstrukturierte Chunks | Keine | Keine | Separater Browser-Tab | Lokal, hohes Rauschen ohne Graph-Invarianten |
| **Gehostetes Memory-SaaS** | Anbieter-verwaltet | Variiert | Keine im lokalen Harness | Cloud-Dashboard | Kostenpflichtig, Cloud-Sync, Konto nötig |
| **Confluence / Notion / Linear** | PM-Dokumente / Tickets | Manuelles Archivieren | Keine im Coding-Harness | Externe Web-UI | Kostenpflichtiges SaaS, getrennt von lokalem Git |

---

## Datenschutz & Offline-Garantie

**Keine Cloud-Synchronisation. Null Telemetrie.**

- **`wikiwiz mcp` und `wikiwiz hook` laufen 100 % offline** mit null ausgehenden Netzwerkaufrufen.
- **Null Telemetrie und null npm-`postinstall`-Beacons.** Veröffentlichte Pakete haben null externe Laufzeit-Abhängigkeiten und null Netzwerk-Callbacks bei der Installation.
- **Datenschutzfreundliche passive Update-Prüfung (abschaltbar).** Um auf neue Versionen hinzuweisen, fragen WikiWiz-UI und interaktive CLI höchstens alle 4 Stunden öffentliche npm-Metadaten (`GET https://registry.npmjs.org/wikiwiz/latest`) ab – ohne Benutzer-IDs, Versionsparameter oder Workspace-Daten. Jederzeit deaktivierbar unter **Settings → Updates** oder per `WIKIWIZ_NO_UPDATE_CHECK=1`, `DO_NOT_TRACK=1`, `CI=true` oder `WIKIWIZ_NO_TELEMETRY=1`.
- **Keine Erfassung sensibler Daten.** WikiWiz sammelt niemals PII, IP-Adressen, Repository-Namen, Dateipfade oder Quellcode.
- **Lokale `.wikiwiz/telemetry.sqlite` bleibt strikt auf der Festplatte.** Diese von Git ignorierte SQLite-Datei in deinem Workspace protokolliert lediglich lokale Guardrail-Abdeckung und Sweeper-Läufe – sie verlässt deinen Rechner nie.
- **Ausschließlich passive Verteilungsmetriken.** Download- und Installationszahlen stammen ausschließlich aus öffentlichen Registry-Zählern (npm, VS Code Marketplace, Open VSX, GitHub Releases/Traffic) und cookiefreier Analyse auf `wizmodget.com`.

Die vollständige Richtlinie findest du in [`PRIVACY.md`](PRIVACY.md).

---

## Schnellstart

Erfordert **[Node.js](https://nodejs.org/en/download) `>= 22.16.0`** (Node 24+ LTS empfohlen; nutzt Nodes integriertes `node:sqlite` mit FTS5 – null externe npm-Laufzeitabhängigkeiten).

```sh
npm install -g wikiwiz

# WikiWiz MCP-Tools, Turn-1-Skill und Lifecycle-Hooks in deinem Harness einrichten:
# Full Experience (UI + MCP + Hooks):
wikiwiz install antigravity   # Google Antigravity 2.0
wikiwiz install codex         # ChatGPT / Codex Desktop & CLI (nicht chatgpt.com)
wikiwiz install vscode        # VS Code (zusätzlich die .vsix-Erweiterung unten installieren)
# (Für DeepSeek Harness / DSH bitte wikiwiz-dsh-plugin installieren.)

# Headless (MCP + Hooks, oder MCP + In-Chat-UI ohne Sidebar-Pin):
wikiwiz install claude-code     # Claude Code CLI (Hooks + MCP + Skill)
wikiwiz install claude-desktop  # Claude Desktop Chat & Code (In-Chat MCP App UI; nicht claude.ai)
wikiwiz install cursor          # Grok Build Desktop, ehemals Cursor (~/.cursor)
wikiwiz install grok-build      # Grok Build CLI/TUI (~/.grok)
wikiwiz install kiro            # AWS Kiro

# Lokale Konfiguration, MCP-Tools, Hooks und Abdeckung offline prüfen
# (danach den Ziel-Host neu starten, damit WikiWiz geladen wird):
wikiwiz doctor
```

> **Hinweis:** Installiere `wikiwiz` global (`npm install -g wikiwiz`) statt über kurzlebige `npx`- / `pnpm dlx`-Caches, damit Harness-Konfigurationen auf einen stabilen Pfad verweisen.

### ChatGPT / Codex Desktop (`wikiwiz install codex`)

`wikiwiz install codex` installiert das lokale WikiWiz-Plugin (`wikiwiz@wikiwiz-local`) samt Lifecycle-Hooks und Skills in `~/.codex` (Codex CLI teilt denselben Plugin-MCP-Server und dieselben Hooks im Terminal).

1. **Beende und öffne** die ChatGPT-/Codex-Desktop-App vollständig neu (`⌘Q` unter macOS).
2. Öffne **More → WikiWiz** in der linken Seitenleiste (oder **WikiWiz** im **Open**-Tab eines beliebigen Threads).
3. **In der linken Seitenleiste anheften:** Klicke auf **More → Customize sidebar** und aktiviere **WikiWiz**, damit es dauerhaft oben angepinnt bleibt.

### Claude Desktop (`wikiwiz install claude-desktop`)

`wikiwiz install claude-desktop` trägt WikiWiz schonend in `claude_desktop_config.json` ein (bestehende Einstellungen und MCP-Server bleiben erhalten) und stellt die interaktive In-Chat- / Side-Panel-MCP-App-UI sowie `+`-Menü-Kurzbefehle bereit.

1. **Beende und öffne** Claude Desktop vollständig neu (`⌘Q` unter macOS).
2. Bitte Claude in jedem **Chat**- oder **Code**-Gespräch um **„Open WikiWiz“** (oder nutze **`+` → Plugins → Open WikiWiz** / **Review WikiWiz Inbox**) und erweitere die Karte zum Seitenpanel oder Vollbild. Tipp: Hefte einen Chat mit geöffnetem WikiWiz an (**`···` → Pin**), damit es mit einem Klick ganz oben in Claudes Seitenleiste bleibt.
3. *(Optional für Claude-Code-Hooks & Transkripte)* Führe zusätzlich `wikiwiz install claude-code` aus.

> **Hinweis:** Claude Desktop erlaubt derzeit kein Anheften lokaler stdio-MCP-Server in der linken Seitenleiste; daher bleibt es außerhalb von **Full Experience**, obwohl die interaktive WikiWiz-UI im Chat läuft.

### VS-Code-Editor-UI (`.vsix`)

Installiere **`wizmodget.wikiwiz-vscode`** aus dem VS Code Marketplace, Open VSX oder über die `.vsix`-Datei unter [GitHub Releases](https://github.com/wizmodget/wikiwiz/releases) für die native Seitenleiste und Vollansicht (`WikiWiz: Open Workspace` oder Buch-Symbol im Header), WYSIWYG-Editor, Inbox-Review und System-flow-Graph in **VS Code**.

> **Hinweis zur ersten VS-Code-Sitzung:** Meldet die allererste Agent-Sitzung direkt nach der Installation `MCP server "WikiWiz" is blocked by the managed policy`, lade das VS-Code-Fenster neu und starte eine neue Sitzung.

### Unterstützte Harnesses & Funktionsmatrix

WikiWiz trennt Harnesses klar in zwei Modi, die von `wikiwiz doctor` wortwörtlich ausgegeben werden: **Full Experience** (eingebettete UI + MCP-Tools + Hooks) und **Headless** (MCP-Tools + Hooks, ohne eingebaute UI). Bietet ein Host keinen nativen Lifecycle-Hook oder kein lokales Transkriptformat, greift WikiWiz transparent auf MCP-Tools und die kanonische `SKILL.md` zurück. Nutzt du einen **Headless**-Harness und möchtest die visuelle Lese-/Inbox-UI, öffne denselben Ordner einfach in einem Full-Experience-Host (Antigravity, ChatGPT / Codex Desktop, DSH oder VS Code), bis der eigenständige `wikiwiz open`-Launcher erscheint.

#### Full Experience (UI + MCP + Hooks)

| Harness | Installation / Anbindung | MCP-Tools | Turn-1-Kontext | Pre-Edit-Guardrails | Auto-Capture / Stop | Transkript-Destillation | Native UI |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Google Antigravity 2.0** (`antigravity`) | `wikiwiz install antigravity` | 6 MCP-Tools | Nativer Hook (`SessionStart`) | Nativer Hook (`PreToolUse`) | Nativer Hook (`Stop`) | Nativer Adapter | MCP App UI (`SEP-1865`) |
| **ChatGPT / Codex (Desktop & CLI)** (`codex`) | `wikiwiz install codex` | 6 MCP-Tools | Nativer Hook (`SessionStart`) | Nativer Hook (`PreToolUse`) | Nativer Hook (`Stop` + `SessionEnd`) | Nativer Adapter | MCP App UI (`SEP-1865` + OpenAI Extensions) |
| **DeepSeek Harness (DSH)** (`dsh`) | `wikiwiz-dsh-plugin` | In-Process (6 Tools) | Nativer Hook (In-Process) | Nativer Hook (In-Process) | Nativer Hook (`turn/end`) | Nativer Adapter | Native UI (linke Sidebar) |
| **VS Code (Copilot Agent Mode)** (`vscode`) | `wikiwiz install vscode` + `.vsix` | 6 MCP-Tools | Nativer Hook (`SessionStart`) | Nativer Hook (`PreToolUse`) | Nativer Hook (`Stop`) | Vom Host nicht bereitgestellt | VS-Code-Erweiterung (`.vsix`) |

#### Headless (MCP + Hooks, oder MCP + In-Chat-UI ohne Sidebar-Pin)

| Harness | Installation / Anbindung | MCP-Tools | Turn-1-Kontext | Pre-Edit-Guardrails | Auto-Capture / Stop | Transkript-Destillation | Native UI |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Claude Code (CLI)** (`claude-code`) | `wikiwiz install claude-code` | 6 MCP-Tools | Nativer Hook (`SessionStart`) | Nativer Hook (`PreToolUse`) | Nativer Hook (`Stop` + `SessionEnd`) | Nativer Adapter | Vom Host nicht bereitgestellt |
| **Claude Desktop (Chat & Code)** (`claude-desktop`) | `wikiwiz install claude-desktop` | 6 MCP-Tools | MCP-Fallback | Vom Host nicht bereitgestellt | MCP-Fallback | Vom Host nicht bereitgestellt | MCP App UI (In-Chat / Side-Panel; kein Sidebar-Pin) |
| **Grok Build Desktop (ehem. Cursor)** (`cursor`) | `wikiwiz install cursor` | 6 MCP-Tools | Nativer Hook (`sessionStart`) | Nativer Hook (`preToolUse` + `beforeShellExecution`) | Nativer Hook (`stop` + `sessionEnd`) | Nativer Adapter (`CursorTranscriptAdapter`) | Vom Host nicht bereitgestellt |
| **Grok Build CLI** (`grok-build`) | `wikiwiz install grok-build` | 6 MCP-Tools | Nativer Hook (`SessionStart`) | Nativer Hook (`PreToolUse`) | Skill-Fallback | Vom Host nicht bereitgestellt | Vom Host nicht bereitgestellt |
| **AWS Kiro** (`kiro`) | `wikiwiz install kiro` | 6 MCP-Tools | MCP-Fallback | Nativer Hook (`PreToolUse`) | Nativer Hook (`AgentStop`) | Vom Host nicht bereitgestellt | Vom Host nicht bereitgestellt |

#### Nicht unterstützte & veraltete Ziele

- **In `v1.2.x` nicht unterstützt:** **`claude.ai`**-Web/Cloud-Sitzungen *(nutze lokal **Claude Desktop** mit `wikiwiz install claude-desktop` oder **Claude Code CLI** mit `wikiwiz install claude-code`)*, **`chatgpt.com`** im Browser *(nutze **ChatGPT / Codex Desktop** mit `wikiwiz install codex` für Full Experience)* sowie reine Cloud-Agents ohne lokale stdio-MCP-Server. Andere lokale MCP-Clients können sich manuell über `wikiwiz mcp` verbinden (ohne offiziellen Installer, Hooks oder UI).
- **Veraltete Legacy-CLI-Ziele** *(mit Deprecation-Warnung zur Abwärtskompatibilität erhalten; nicht unterstützt)*:
  - `windsurf` — **Devin** *(ehem. Windsurf)*: schreibt nur Legacy-Konfiguration unter `~/.codeium/windsurf/`; nicht gegen den nativen lokalen Agenten von Devin Desktop verifiziert.
  - `cline` — **Replit / Cline** *(ehem. Cline, Dez. 2026 von Replit übernommen)*: schreibt nur Legacy-Cline-BYOK-Konfiguration; konfiguriert nicht den gehosteten Replit Agent.
- **Entfernt:** **Roo Code** (im Mai 2026 eingestellt).

> Führe jederzeit `wikiwiz doctor` (oder `wikiwiz doctor --json`) aus, um lokale Konfigurationsdateien und die `capabilityMatrix` offline (`networkCalls: 0`) zu prüfen. Da `doctor` offline läuft, starte deinen Ziel-Host danach immer neu, um das Laden von WikiWiz zu bestätigen.

---

## Zentrale CLI-Befehle

```sh
wikiwiz verify [--worktree | --ref <git-ref>] [--json]   # Offline-Graphprüfung in < 1 Sekunde
wikiwiz index [--worktree | --ref <git-ref>] [--json]    # Neuaufbau der lokalen .wikiwiz/*.sqlite-Sidecars
wikiwiz compile --scope <selector> [--budget <tokens>]   # Deterministisches, scope-gebundenes ContextPack
wikiwiz sweep [--if-dirty | --all-registered] [--json]   # Vollständiger Sweeper-Audit (Transkripte, Commits, Drift)
wikiwiz mcp [--ui-apps] [--workspace <path>]             # Offline-stdio-MCP-JSON-RPC-2.0-Server
wikiwiz hook <session-start|pre-tool-use|post-tool-use|stop> --harness <name>
wikiwiz install <harness> [--dry-run] [--json]           # MCP, Skills und Hooks im Benutzerbereich einrichten
wikiwiz doctor [--json]                                  # Offline-Installations- und 7-Säulen-Audit
wikiwiz sync                                             # Isolierter Git-Commit nur für wiki/
wikiwiz workspace add <path> [--name <label>]            # Workspace in ~/.wikiwiz/registry.json registrieren
wikiwiz workspace rename <path-or-id> --name <label>     # Anzeigenamen eines registrierten Workspace ändern
wikiwiz workspace remove <path>                          # Workspace abmelden (löscht niemals Dateien)
wikiwiz update [--check | --apply]                       # Auf Updates prüfen oder global aktualisieren
```

---

## Deinstallation

```sh
npm uninstall -g wikiwiz
```

- **Editor- & DSH-Plugins:** Deinstalliere **`wizmodget.wikiwiz-vscode`** in den VS-Code-Erweiterungen oder entferne **`wikiwiz-dsh-plugin`** in DeepSeek Harness, falls installiert.
- **Harness-Konfiguration:** Entferne die von `wikiwiz install` geschriebenen MCP-Server-, Hook- und Skill-Einträge im Konfigurationsverzeichnis deines Harnesses (z. B. `~/.gemini/config/plugins/wikiwiz`, `~/.claude.json` & `~/.claude/settings.json`, `~/.codex/`, `~/.cursor/`, `~/.grok/`, `~/.kiro/` oder VS-Code-Benutzer-`mcp.json` & `~/.copilot/`) und starte den Host neu.
- **Deine lokalen Dateien bleiben sicher:** Eine Deinstallation löscht niemals deine Markdown-Dokumente (`wiki/` oder `~/.wikiwiz/vaults/`). Lokale Indizes (`.wikiwiz/*.sqlite`) und `~/.wikiwiz/` können jederzeit gelöscht werden.

---

## Repository-Aufbau

| Pfad | Rolle |
| --- | --- |
| `packages/cli/` | Eigenständige **`wikiwiz`**-npm-CLI ohne Abhängigkeiten (bündelt core, runtime, UI, MCP & `mcp-app.js`) |
| `packages/dsh-plugin/` | Eigenständiges **`wikiwiz-dsh-plugin`**-Paket ohne Abhängigkeiten für DeepSeek Harness |
| `packages/vscode/` | Universelle Code-OSS-Erweiterung, offline gepackt als **`wikiwiz-vscode-1.2.0.vsix`** |
| `packages/core/` | Headless-Graph-Parser, Compiler, Git-Objektleser, SQLite-Sidecars, Harvester & Gardener (`private`) |
| `packages/runtime/` | Host-neutrale Workspace-Runtime, RPC-Service, 6 *Pull-First*-Tools & Harness-Guardrails (`private`) |
| `packages/ui/` | Portable `WikiWebShell`-UI für DSH, VS-Code-Webview und `SEP-1865` MCP Apps (`private`) |
| `packages/mcp/` | Abhängigkeitsfreier JSON-RPC-2.0-stdio-MCP-Server & `SEP-1865`-MCP-App-Bundler (`private`) |
| `PRIVACY.md` | Vollständige Richtlinie zu Null-Telemetrie, Offline-Betrieb und passiver Update-Prüfung |
| `CHANGELOG.md` | Benutzerorientierte Versionshistorie und Patch-Notes |

---

## Entwicklung

Erfordert **Node.js `>= 22.16.0`** und **pnpm**:

```sh
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

Alle Tests laufen 100 % offline ohne Netzwerkaufrufe. Um zusätzlich das VS-Code-`.vsix` lokal zu bauen:

```sh
pnpm --filter @wikiwiz/vscode build
```

---

## Lizenz

Lizenziert unter der **Apache License, Version 2.0** – siehe [`LICENSE`](LICENSE) und [`NOTICE`](NOTICE).
