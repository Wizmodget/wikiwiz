<!-- wikiwiz-readme-source-sha256: dec6e32763c498bc691143e9a9d5c1da1f498830c40a4309f4ad9999fc3fed1d -->
# WikiWiz by Wizmodget

[English](README.md) | [简体中文](README.zh-CN.md) | [हिन्दी](README.hi.md) | **Español** | [Français](README.fr.md) | [العربية](README.ar.md) | [Deutsch](README.de.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Tiếng Việt](README.vi.md)

**Memoria organizacional compilada, respaldada en Git y guardrails de IA *pull-first* para agentes de programación y editores.**

**100% gratis en local · Paid Tier: None · Sin cuentas · Sin sincronización en la nube · Cero telemetría.**

WikiWiz se ejecuta directamente dentro de tu entorno de agentes (*coding harness*) mediante hooks nativos de ciclo de vida y un servidor MCP stdio compacto sin red, además de ofrecer una interfaz visual integrada (vista general Home, editor visual de Markdown, diffs Antes/Después en Inbox y mapa System flow) en hosts **Full Experience**, y modo **Headless** (herramientas MCP + guardrails, sin interfaz integrada) en CLIs y harnesses orientados a agentes. Guarda decisiones duraderas, especificaciones, invariantes y trampas conocidas como Markdown plano (separado de los archivos del proyecto o dentro de la carpeta `wiki/` del repositorio), compila índices SQLite locales desechables (`.wikiwiz/*.sqlite`) y aplica guardrails *pull-first* desde una única base de código local.

### Huella de tokens y arquitectura *Pull-First*

- **6 herramientas MCP canónicas *pull-first*** (`wikiwiz_search`, `node_read`, `graph_impact`, `wikiwiz_check`, `wikiwiz_capture`, `proposals_submit`), más el lanzador opcional `wikiwiz_open` MCP App (`7` herramientas visibles para el modelo con `--ui-apps`; `2` herramientas puente solo para la app ocultas mediante `visibility: ["app"]`).
- **Sin precarga masiva:** mapa inicial de Turno 1 de `<= 250` tokens por MCP (`<= 350` en DSH), resultados de búsqueda de ~100 tokens y lecturas escalonadas (`L0` ~30 tokens, `L1` ~200 tokens) antes de cargar el Markdown completo `L2`.

### Soporte nativo para bases de conocimiento en 10 idiomas

WikiWiz funciona de forma nativa en repositorios escritos en **inglés, chino simplificado (`zh-CN`), hindi (`hi`), español (`es`), francés (`fr`), árabe (`ar`), alemán (`de`), japonés (`ja`), coreano (`ko`) y vietnamita (`vi`)**, sin tokenizadores externos ni migraciones de base de datos:

- **Búsqueda de texto completo multilingüe sin cambios de DDL:** la proyección integrada sobre SQLite FTS5 gestiona bigramas CJK sin espacios y términos mixtos (`SQLite连接池`), preserva marcas combinatorias del hindi (devanagari) y árabe, normaliza variantes árabes (Alef, Teh Marbuta y tashkeel), empareja consultas sin tildes en español/francés/vietnamita (`dinh nghia du lieu` → `định nghĩa dữ liệu`), dígrafos alemanes `ß`/diéresis (`Groesse`/`Uebersicht`/`Strasse`) y ligaduras francesas (`coeur` → `cœur`), devolviendo fragmentos limpios del texto original.
- **Seguridad IME, lectura RTL e IA en tu idioma:** los guardias `isComposing` evitan cortes o envíos prematuros al escribir con IME en el editor visual y la paleta de comandos; la prosa en árabe se muestra de derecha a izquierda (`dir="auto"`) manteniendo bloques de código y rutas de izquierda a derecha (`dir="ltr"`); las respuestas citadas, resúmenes de Home, borradores de inicio y resúmenes de revisión responden automáticamente en el idioma de tu proyecto con conteo de palabras Unicode preciso.

### Cómo se compara WikiWiz

| Enfoque | Estado epistémico y entrega | Tombstones y sustitución | Guardrails `PreToolUse` | Diffs en Inbox y auditoría Sweeper | Local-first / Precio |
| --- | --- | --- | --- | --- | --- |
| **WikiWiz by Wizmodget** | Ratificado vs. exploratorio y estado de entrega | Integrado (`superseded-by`, tombstones) | Hooks nativos + respaldo MCP | Diffs Antes/Después + auditorías Sweeper contra commits | **100% gratis en local** (`Paid Tier: None`, Apache-2.0) |
| **`AGENTS.md` / `CLAUDE.md` plano** | Ninguno (un solo archivo plano) | Solo edición manual | Ninguno (solo prompt) | Ninguno | Gratis, pero infla el contexto en cada turno |
| **MCPs de Markdown plano** | Volcados de archivos completos | Ninguno | Ninguno | Ninguno | Local, sin gobernanza ni control de deriva |
| **MCPs vectoriales / panel local** | Fragmentos sin estructura | Ninguno | Ninguno | Pestaña separada del navegador | Local, alto ruido sin invariantes de grafo |
| **SaaS de memoria alojada** | Gestionado por proveedor | Variable | Ninguno en el harness local | Panel en la nube | Planes de pago, nube y cuentas obligatorias |
| **Confluence / Notion / Linear** | Docs de PM / tickets humanos | Archivo manual | Ninguno en el harness | Web externa | SaaS de pago, desconectado de Git local |

---

## Garantía de privacidad y modo sin conexión

**Sin sincronización en la nube. Cero telemetría.**

- **`wikiwiz mcp` y `wikiwiz hook` funcionan 100% sin conexión** con cero llamadas salientes de red.
- **Cero telemetría y cero balizas `postinstall` de npm.** Los paquetes publicados tienen cero dependencias npm en tiempo de ejecución y cero callbacks de red al instalar.
- **Comprobación pasiva de actualizaciones respetuosa con la privacidad (desactivable).** Para avisarte cuando haya una versión nueva, la interfaz y la CLI interactiva consultan los metadatos públicos de npm (`GET https://registry.npmjs.org/wikiwiz/latest`) como máximo cada 4 horas, sin IDs de usuario, parámetros de versión ni datos del proyecto. Puedes desactivarlo en **Settings → Updates** o con `WIKIWIZ_NO_UPDATE_CHECK=1`, `DO_NOT_TRACK=1`, `CI=true` o `WIKIWIZ_NO_TELEMETRY=1`.
- **Cero recopilación de datos sensibles.** WikiWiz nunca recopila PII, direcciones IP, nombres de repositorios, rutas de archivos ni código fuente.
- **El archivo local `.wikiwiz/telemetry.sqlite` permanece estrictamente en disco.** Es un SQLite local ignorado por Git dentro de tu espacio de trabajo que registra la cobertura de guardrails y ejecuciones locales de Sweeper; nunca sale de tu máquina.
- **Solo métricas pasivas de distribución.** Los conteos de descargas provienen únicamente de contadores públicos de registros (npm, VS Code Marketplace, Open VSX, GitHub Releases/Traffic) y analítica sin cookies en `wizmodget.com`.

Lee la política completa en [`PRIVACY.md`](PRIVACY.md).

---

## Inicio rápido

Requiere **[Node.js](https://nodejs.org/en/download) `>= 22.16.0`** (se recomienda Node 24+ LTS; usa `node:sqlite` integrado con FTS5, sin dependencias externas de npm en ejecución).

```sh
npm install -g wikiwiz

# Conecta herramientas MCP, skill de Turno 1 y hooks de ciclo de vida en tu harness:
# Full Experience (UI + MCP + hooks):
wikiwiz install antigravity   # Google Antigravity 2.0
wikiwiz install codex         # ChatGPT / Codex Desktop & CLI (no chatgpt.com)
wikiwiz install vscode        # VS Code (instala también la extensión .vsix abajo)
# (Para DeepSeek Harness / DSH, instala wikiwiz-dsh-plugin.)

# Headless (MCP + hooks, o MCP + interfaz en chat sin anclaje lateral):
wikiwiz install claude-code     # Claude Code CLI (hooks + MCP + skill)
wikiwiz install claude-desktop  # Claude Desktop Chat y Code (MCP App UI en chat; no claude.ai)
wikiwiz install cursor          # Grok Build Desktop, antes Cursor (~/.cursor)
wikiwiz install grok-build      # Grok Build CLI/TUI (~/.grok)
wikiwiz install kiro            # AWS Kiro

# Verifica offline la configuración local, herramientas MCP, hooks y cobertura
# (luego reinicia tu aplicación host para que cargue WikiWiz):
wikiwiz doctor
```

> **Nota:** Instala `wikiwiz` de forma global (`npm install -g wikiwiz`) en lugar de ejecutar `wikiwiz install` desde cachés efímeras de `npx` / `pnpm dlx`, para que la configuración apunte a una ruta estable.

### ChatGPT / Codex Desktop (`wikiwiz install codex`)

`wikiwiz install codex` instala el plugin local de WikiWiz (`wikiwiz@wikiwiz-local`) en `~/.codex` junto con los hooks de ciclo de vida y skills (Codex CLI comparte automáticamente el mismo servidor MCP del plugin y sus hooks en la terminal).

1. **Cierra completamente y vuelve a abrir** la aplicación de escritorio de ChatGPT / Codex (`⌘Q` en macOS).
2. Abre **More → WikiWiz** en la barra lateral izquierda (o abre **WikiWiz** desde la pestaña **Open** de cualquier conversación).
3. **Fíjalo a tu barra lateral izquierda:** haz clic en **More → Customize sidebar** y activa **WikiWiz** para mantenerlo siempre visible arriba.

### Claude Desktop (`wikiwiz install claude-desktop`)

`wikiwiz install claude-desktop` añade WikiWiz a `claude_desktop_config.json` (conservando tus preferencias y servidores MCP existentes) con la interfaz interactiva MCP App en chat / panel lateral y accesos directos en el menú `+`.

1. **Cierra completamente y vuelve a abrir** Claude Desktop (`⌘Q` en macOS).
2. En cualquier conversación de **Chat** o **Code**, pide a Claude **"Open WikiWiz"** (o usa **`+` → Plugins → Open WikiWiz** / **Review WikiWiz Inbox**) y expande la tarjeta para verla en panel lateral o pantalla completa. Consejo: fija un chat con WikiWiz abierto (**`···` → Pin**) para tenerlo a un clic arriba en la barra lateral de Claude.
3. *(Opcional para hooks y transcripciones de Claude Code)* Ejecuta también `wikiwiz install claude-code`.

> **Nota:** Claude Desktop actualmente no permite fijar servidores MCP locales en la barra lateral izquierda, por lo que permanece fuera de **Full Experience** aunque muestre la interfaz interactiva dentro del chat.

### Interfaz en el editor VS Code (`.vsix`)

Instala **`wizmodget.wikiwiz-vscode`** desde VS Code Marketplace, Open VSX o el `.vsix` adjunto en [GitHub Releases](https://github.com/wizmodget/wikiwiz/releases) para obtener la barra lateral nativa y el espacio de lectura completo (`WikiWiz: Open Workspace` o el icono de libro en la cabecera), el editor WYSIWYG, la revisión de propuestas en Inbox y el gráfico System flow en **VS Code**.

> **Nota para la primera sesión en VS Code:** Si la primera sesión justo tras instalar muestra `MCP server "WikiWiz" is blocked by the managed policy`, recarga la ventana de VS Code e inicia una nueva sesión.

### Harnesses compatibles y matriz de capacidades

WikiWiz divide los harnesses en dos modos claros reportados literalmente por `wikiwiz doctor`: **Full Experience** (interfaz integrada + herramientas MCP + hooks) y **Headless** (herramientas MCP + hooks, sin interfaz integrada). Cuando un host no expone un hook nativo o un formato de transcripción local, WikiWiz recurre de forma transparente a las herramientas MCP y al `SKILL.md` canónico. Si usas un harness **Headless** y quieres la interfaz visual de lectura e Inbox, abre el mismo proyecto en cualquier host Full Experience (Antigravity, ChatGPT / Codex Desktop, DSH o VS Code) hasta que llegue el lanzador independiente `wikiwiz open`.

#### Full Experience (UI + MCP + Hooks)

| Harness | Instalación / Conexión | Herramientas MCP | Contexto Turno 1 | Guardrails previos a edición | Auto-captura / Stop | Destilación de sesiones | UI nativa |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Google Antigravity 2.0** (`antigravity`) | `wikiwiz install antigravity` | 6 herramientas MCP | Hook nativo (`SessionStart`) | Hook nativo (`PreToolUse`) | Hook nativo (`Stop`) | Adaptador nativo | MCP App UI (`SEP-1865`) |
| **ChatGPT / Codex (Desktop & CLI)** (`codex`) | `wikiwiz install codex` | 6 herramientas MCP | Hook nativo (`SessionStart`) | Hook nativo (`PreToolUse`) | Hook nativo (`Stop` + `SessionEnd`) | Adaptador nativo | MCP App UI (`SEP-1865` + OpenAI Extensions) |
| **DeepSeek Harness (DSH)** (`dsh`) | `wikiwiz-dsh-plugin` | En proceso (6 herramientas) | Hook nativo (en proceso) | Hook nativo (en proceso) | Hook nativo (`turn/end`) | Adaptador nativo | UI nativa (barra izquierda) |
| **VS Code (Copilot Agent Mode)** (`vscode`) | `wikiwiz install vscode` + `.vsix` | 6 herramientas MCP | Hook nativo (`SessionStart`) | Hook nativo (`PreToolUse`) | Hook nativo (`Stop`) | No expuesto por el host | Extensión VS Code (`.vsix`) |

#### Headless (MCP + Hooks, o MCP + UI en chat sin barra lateral fija)

| Harness | Instalación / Conexión | Herramientas MCP | Contexto Turno 1 | Guardrails previos a edición | Auto-captura / Stop | Destilación de sesiones | UI nativa |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Claude Code (CLI)** (`claude-code`) | `wikiwiz install claude-code` | 6 herramientas MCP | Hook nativo (`SessionStart`) | Hook nativo (`PreToolUse`) | Hook nativo (`Stop` + `SessionEnd`) | Adaptador nativo | No expuesto por el host |
| **Claude Desktop (Chat & Code)** (`claude-desktop`) | `wikiwiz install claude-desktop` | 6 herramientas MCP | Respaldo MCP | No expuesto por el host | Respaldo MCP | No expuesto por el host | MCP App UI (chat / panel lateral; sin barra lateral fija) |
| **Grok Build Desktop (antes Cursor)** (`cursor`) | `wikiwiz install cursor` | 6 herramientas MCP | Hook nativo (`sessionStart`) | Hook nativo (`preToolUse` + `beforeShellExecution`) | Hook nativo (`stop` + `sessionEnd`) | Adaptador nativo (`CursorTranscriptAdapter`) | No expuesto por el host |
| **Grok Build CLI** (`grok-build`) | `wikiwiz install grok-build` | 6 herramientas MCP | Hook nativo (`SessionStart`) | Hook nativo (`PreToolUse`) | Respaldo por skill | No expuesto por el host | No expuesto por el host |
| **AWS Kiro** (`kiro`) | `wikiwiz install kiro` | 6 herramientas MCP | Respaldo MCP | Hook nativo (`PreToolUse`) | Hook nativo (`AgentStop`) | No expuesto por el host | No expuesto por el host |

#### Destinos no compatibles y obsoletos

- **No compatibles en `v1.2.x`:** sesiones web/nube de **`claude.ai`** *(usa **Claude Desktop** con `wikiwiz install claude-desktop` o **Claude Code CLI** con `wikiwiz install claude-code` en local)*, **`chatgpt.com`** web *(usa **ChatGPT / Codex Desktop** con `wikiwiz install codex` para Full Experience)* y agentes exclusivamente en la nube que no pueden lanzar servidores MCP stdio locales. Cualquier otro cliente MCP local puede conectarse manualmente vía `wikiwiz mcp` (sin soporte oficial: sin instalador, hooks ni UI).
- **Destinos CLI heredados obsoletos** *(conservados con aviso de obsolescencia por compatibilidad; sin soporte oficial)*:
  - `windsurf` — **Devin** *(antes Windsurf)*: solo escribe configuración heredada en `~/.codeium/windsurf/`; no verificado con el agente local nativo de Devin Desktop.
  - `cline` — **Replit / Cline** *(antes Cline, adquirido por Replit en dic. 2026)*: solo escribe configuración heredada Cline BYOK; no configura el agente alojado de Replit.
- **Eliminado:** **Roo Code** (cerrado en mayo de 2026).

> Ejecuta `wikiwiz doctor` (o `wikiwiz doctor --json`) en cualquier momento para auditar tus archivos locales e inspeccionar la `capabilityMatrix` sin conexión (`networkCalls: 0`). Como `doctor` se ejecuta sin conexión, reinicia siempre tu aplicación host para confirmar que cargó WikiWiz.

---

## Comandos principales de la CLI

```sh
wikiwiz verify [--worktree | --ref <git-ref>] [--json]   # Verificación offline del grafo en <1s
wikiwiz index [--worktree | --ref <git-ref>] [--json]    # Reconstruir sidecars desechables .wikiwiz/*.sqlite
wikiwiz compile --scope <selector> [--budget <tokens>]   # ContextPack determinista por alcance
wikiwiz sweep [--if-dirty | --all-registered] [--json]   # Auditoría completa de Sweeper (transcripciones, commits, deriva)
wikiwiz mcp [--ui-apps] [--workspace <path>]             # Servidor stdio MCP JSON-RPC 2.0 sin red
wikiwiz hook <session-start|pre-tool-use|post-tool-use|stop> --harness <name>
wikiwiz install <harness> [--dry-run] [--json]           # Configurar MCP, skills y hooks a nivel de usuario
wikiwiz doctor [--json]                                  # Auditoría offline de instalación y 7 pilares
wikiwiz sync                                             # Commit Git aislado solo de wiki/
wikiwiz workspace add <path> [--name <label>]            # Registrar un proyecto en ~/.wikiwiz/registry.json
wikiwiz workspace rename <path-or-id> --name <label>     # Renombrar etiqueta de un proyecto registrado
wikiwiz workspace remove <path>                          # Desregistrar un proyecto (nunca borra archivos)
wikiwiz update [--check | --apply]                       # Comprobar actualizaciones o actualizar globalmente
```

---

## Desinstalación

```sh
npm uninstall -g wikiwiz
```

- **Extensiones de editor y DSH:** Desinstala **`wizmodget.wikiwiz-vscode`** en las extensiones de VS Code o elimina **`wikiwiz-dsh-plugin`** en DeepSeek Harness si los instalaste.
- **Configuración del harness:** Elimina las entradas de servidor MCP, hooks y skills escritas por `wikiwiz install` en el directorio de configuración de tu harness (p. ej. `~/.gemini/config/plugins/wikiwiz`, `~/.claude.json` y `~/.claude/settings.json`, `~/.codex/`, `~/.cursor/`, `~/.grok/`, `~/.kiro/`, o `mcp.json` de usuario en VS Code y `~/.copilot/`) y reinicia el host.
- **Tus archivos locales siguen intactos:** Desinstalar nunca borra tus documentos Markdown (`wiki/` o `~/.wikiwiz/vaults/`). Puedes borrar los índices desechables (`.wikiwiz/*.sqlite`) y `~/.wikiwiz/` cuando quieras.

---

## Estructura del repositorio

| Ruta | Función |
| --- | --- |
| `packages/cli/` | CLI npm independiente sin dependencias **`wikiwiz`** (empaqueta core, runtime, UI, MCP y `mcp-app.js`) |
| `packages/dsh-plugin/` | Paquete independiente sin dependencias **`wikiwiz-dsh-plugin`** para DeepSeek Harness |
| `packages/vscode/` | Extensión universal para Code-OSS empaquetada offline en **`wikiwiz-vscode-1.2.0.vsix`** |
| `packages/core/` | Analizador de grafo headless, compilador, lector Git, sidecars SQLite, Harvester y Gardener (`private`) |
| `packages/runtime/` | Runtime de espacio de trabajo agnóstico al host, servicio RPC, 6 herramientas *pull-first* y guardrails (`private`) |
| `packages/ui/` | Interfaz portable `WikiWebShell` compartida por DSH, Webview de VS Code y `SEP-1865` MCP Apps (`private`) |
| `packages/mcp/` | Servidor stdio MCP JSON-RPC 2.0 sin dependencias y empaquetador `SEP-1865` MCP App (`private`) |
| `PRIVACY.md` | Política completa de cero telemetría, uso sin conexión y comprobación pasiva de versiones |
| `CHANGELOG.md` | Historial de versiones y notas de cambios para usuarios |

---

## Desarrollo

Requiere **Node.js `>= 22.16.0`** y **pnpm**:

```sh
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

Las pruebas se ejecutan 100% sin conexión y sin llamadas de red. Para empaquetar también el `.vsix` de VS Code en local:

```sh
pnpm --filter @wikiwiz/vscode build
```

---

## Licencia

Distribuido bajo la licencia **Apache License, Version 2.0** — consulta [`LICENSE`](LICENSE) y [`NOTICE`](NOTICE).
