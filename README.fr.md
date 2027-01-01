<!-- wikiwiz-readme-source-sha256: dec6e32763c498bc691143e9a9d5c1da1f498830c40a4309f4ad9999fc3fed1d -->
# WikiWiz by Wizmodget

[English](README.md) | [简体中文](README.zh-CN.md) | [हिन्दी](README.hi.md) | [Español](README.es.md) | **Français** | [العربية](README.ar.md) | [Deutsch](README.de.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Tiếng Việt](README.vi.md)

**Mémoire organisationnelle compilée, stockée dans Git, et garde-fous IA *pull-first* pour agents de code et éditeurs.**

**100% gratuit en local · Paid Tier: None · Sans compte · Sans synchronisation cloud · Zéro télémétrie.**

WikiWiz s'exécute directement dans votre harnais de développement (*coding harness*) via des hooks de cycle de vie natifs et un serveur MCP stdio compact sans réseau, avec une interface visuelle intégrée (vue d'ensemble Home, éditeur Markdown visuel, diffs Avant/Après dans Inbox et carte System flow) sur les hôtes **Full Experience**, et un mode **Headless** (outils MCP + garde-fous, sans interface intégrée) sur les CLIs et harnais orientés agents. Il stocke les décisions durables, spécifications, invariants et pièges connus en Markdown brut (séparé de vos fichiers projet ou dans le dossier `wiki/` du dépôt), compile des index SQLite locaux jetables (`.wikiwiz/*.sqlite`) et applique des garde-fous *pull-first* depuis une base de code locale unique.

### Empreinte de tokens et architecture *Pull-First*

- **6 outils MCP canoniques *pull-first*** (`wikiwiz_search`, `node_read`, `graph_impact`, `wikiwiz_check`, `wikiwiz_capture`, `proposals_submit`), plus le lanceur optionnel `wikiwiz_open` MCP App (`7` outils exposés au modèle avec `--ui-apps` ; `2` outils pont réservés à l'app masqués via `visibility: ["app"]`).
- **Zéro préchargement massif :** carte initiale de Tour 1 `<= 250` tokens en MCP (`<= 350` dans DSH), résultats de recherche ~100 tokens, et lectures par paliers (`L0` ~30 tokens, `L1` ~200 tokens) avant de charger le Markdown complet `L2`.

### Prise en charge native de 10 langues pour la base de connaissances

WikiWiz fonctionne nativement sur les dépôts rédigés en **anglais, chinois simplifié (`zh-CN`), hindi (`hi`), espagnol (`es`), français (`fr`), arabe (`ar`), allemand (`de`), japonais (`ja`), coréen (`ko`) et vietnamien (`vi`)**, sans tokeniseur externe ni migration de base de données :

- **Recherche plein texte multilingue zéro-DDL :** la projection SQLite FTS5 intégrée gère les bigrammes CJK sans espaces et les termes mixtes (`SQLite连接池`), préserve les marques combinatoires hindi (devanagari) et arabes, normalise les variantes arabes (Alef, Teh Marbuta, tashkeel), reconnaît les accents, élisions et ligatures françaises (`coeur` → `cœur`, `l'authentification`), le vietnamien sans accents (`dinh nghia du lieu` → `định nghĩa dữ liệu`) et les digrammes allemands (`Groesse`/`Uebersicht`/`Strasse`), tout en renvoyant des extraits propres du texte canonique.
- **Sécurité IME, lecture RTL et IA dans votre langue :** les gardes `isComposing` protègent l'éditeur visuel et la palette de commandes lors de la saisie IME ; la prose arabe s'affiche de droite à gauche (`dir="auto"`) tandis que le code et les chemins restent de gauche à droite (`dir="ltr"`) ; les réponses sourcées, résumés Home, brouillons d'initialisation et synthèses de revue s'adaptent automatiquement à la langue du projet avec un comptage de mots Unicode fiable.

### Comparaison avec d'autres approches

| Approche | Statut épistémique et livraison | Tombstones et remplacement | Garde-fous `PreToolUse` | Diffs Inbox et dérive Sweeper | Local-first / Tarification |
| --- | --- | --- | --- | --- | --- |
| **WikiWiz by Wizmodget** | Ratifié vs exploratoire, état de livraison | Intégré (`superseded-by`, tombstones) | Hooks natifs + repli MCP | Diffs Avant/Après + audits Sweeper sur commits | **100% gratuit en local** (`Paid Tier: None`, Apache-2.0) |
| **`AGENTS.md` / `CLAUDE.md` plat** | Aucun (fichier plat unique) | Édition manuelle uniquement | Aucun (prompt uniquement) | Aucun | Gratuit, mais le contexte gonfle à chaque tour |
| **MCP Markdown brut** | Vidage de fichiers bruts | Aucun | Aucun | Aucun | Local, sans gouvernance ni audit de dérive |
| **MCP vectoriel / tableau local** | Segments non structurés | Aucun | Aucun | Onglet navigateur séparé | Local, bruit élevé sans invariants de graphe |
| **SaaS de mémoire hébergée** | Géré par le fournisseur | Variable | Aucun dans le harnais local | Console cloud | Abonnement payant, cloud et compte requis |
| **Confluence / Notion / Linear** | Docs PM / tickets humains | Archivage manuel | Aucun dans le harnais | Interface web externe | SaaS payant, déconnecté de Git local |

---

## Garantie de confidentialité et fonctionnement hors ligne

**Zéro synchronisation cloud. Zéro télémétrie.**

- **`wikiwiz mcp` et `wikiwiz hook` fonctionnent 100% hors ligne** sans aucun appel réseau sortant.
- **Zéro télémétrie et zéro balise npm `postinstall`.** Les paquets publiés ne comportent aucune dépendance npm d'exécution ni aucun rappel réseau à l'installation.
- **Vérification passive des mises à jour respectueuse de la vie privée (désactivable).** Pour signaler les nouvelles versions, l'interface et la CLI interactive consultent les métadonnées publiques npm (`GET https://registry.npmjs.org/wikiwiz/latest`) au plus toutes les 4 heures, sans identifiant utilisateur, paramètre de version ni donnée projet. Désactivable à tout moment dans **Settings → Updates** ou via `WIKIWIZ_NO_UPDATE_CHECK=1`, `DO_NOT_TRACK=1`, `CI=true` ou `WIKIWIZ_NO_TELEMETRY=1`.
- **Aucune collecte de données sensibles.** WikiWiz ne collecte jamais de PII, d'adresses IP, de noms de dépôts, de chemins de fichiers ni de code source.
- **Le fichier local `.wikiwiz/telemetry.sqlite` reste strictement sur disque.** Ce fichier SQLite local ignoré par Git enregistre la couverture des garde-fous et les exécutions locales de Sweeper — il ne quitte jamais votre machine.
- **Métriques de distribution passives uniquement.** Les statistiques de téléchargement proviennent uniquement des compteurs publics des registres (npm, VS Code Marketplace, Open VSX, GitHub Releases/Traffic) et d'une mesure sans cookies sur `wizmodget.com`.

Consultez la politique complète dans [`PRIVACY.md`](PRIVACY.md).

---

## Démarrage rapide

Nécessite **[Node.js](https://nodejs.org/en/download) `>= 22.16.0`** (Node 24+ LTS recommandé ; utilise le module intégré `node:sqlite` avec FTS5 — zéro dépendance npm externe à l'exécution).

```sh
npm install -g wikiwiz

# Connecter les outils MCP WikiWiz, le skill Turn-1 et les hooks dans votre harnais :
# Full Experience (UI + MCP + hooks) :
wikiwiz install antigravity   # Google Antigravity 2.0
wikiwiz install codex         # ChatGPT / Codex Desktop & CLI (pas chatgpt.com)
wikiwiz install vscode        # VS Code (installez aussi l'extension .vsix ci-dessous)
# (Pour DeepSeek Harness / DSH, installez wikiwiz-dsh-plugin.)

# Headless (MCP + hooks, ou MCP + UI dans le chat sans épinglage latéral) :
wikiwiz install claude-code     # Claude Code CLI (hooks + MCP + skill)
wikiwiz install claude-desktop  # Claude Desktop Chat & Code (MCP App UI en chat ; pas claude.ai)
wikiwiz install cursor          # Grok Build Desktop, ex-Cursor (~/.cursor)
wikiwiz install grok-build      # Grok Build CLI/TUI (~/.grok)
wikiwiz install kiro            # AWS Kiro

# Vérifier hors ligne la configuration locale, les outils MCP, les hooks et la couverture
# (puis redémarrez votre hôte pour charger WikiWiz) :
wikiwiz doctor
```

> **Note :** Installez `wikiwiz` globalement (`npm install -g wikiwiz`) plutôt que via les caches éphémères `npx` / `pnpm dlx` afin que vos configurations pointent vers un chemin exécutable stable.

### ChatGPT / Codex Desktop (`wikiwiz install codex`)

`wikiwiz install codex` installe le plugin local WikiWiz (`wikiwiz@wikiwiz-local`) dans `~/.codex` ainsi que les hooks et skills (Codex CLI partage automatiquement le même serveur MCP du plugin et les hooks dans le terminal).

1. **Quittez complètement puis rouvrez** l'application bureau ChatGPT / Codex (`⌘Q` sur macOS).
2. Ouvrez **More → WikiWiz** dans la barre latérale gauche (ou ouvrez **WikiWiz** depuis l'onglet **Open** de n'importe quel fil).
3. **Épinglez-le dans votre barre latérale gauche :** cliquez sur **More → Customize sidebar** et activez **WikiWiz** pour le garder accessible au premier niveau.

### Claude Desktop (`wikiwiz install claude-desktop`)

`wikiwiz install claude-desktop` ajoute WikiWiz dans `claude_desktop_config.json` (tout en conservant vos préférences et autres serveurs MCP) avec l'interface MCP App interactive dans le chat / panneau latéral et des raccourcis dans le menu `+`.

1. **Quittez complètement puis rouvrez** Claude Desktop (`⌘Q` sur macOS).
2. Dans n'importe quelle conversation **Chat** ou **Code**, demandez à Claude **« Open WikiWiz »** (ou utilisez **`+` → Plugins → Open WikiWiz** / **Review WikiWiz Inbox**) et agrandissez la carte pour passer en panneau latéral ou plein écran. Astuce : épinglez une discussion avec WikiWiz ouvert (**`···` → Pin**) pour y accéder en un clic en haut de la barre latérale de Claude.
3. *(Optionnel pour les hooks et transcriptions Claude Code)* Exécutez aussi `wikiwiz install claude-code`.

> **Note :** Claude Desktop ne permet pas actuellement d'épingler des serveurs MCP locaux dans sa barre latérale gauche ; il reste donc hors de **Full Experience** même s'il affiche l'interface interactive WikiWiz dans le chat.

### Interface éditeur VS Code (`.vsix`)

Installez **`wizmodget.wikiwiz-vscode`** depuis VS Code Marketplace, Open VSX ou le fichier `.vsix` sur [GitHub Releases](https://github.com/wizmodget/wikiwiz/releases) pour bénéficier de la barre latérale native et de l'espace plein onglet (`WikiWiz: Open Workspace` ou l'icône livre en en-tête), de l'éditeur WYSIWYG, de la revue Inbox et du graphe System flow dans **VS Code**.

> **Note première session VS Code :** Si la toute première session agent après installation affiche `MCP server "WikiWiz" is blocked by the managed policy`, rechargez la fenêtre VS Code et démarrez une nouvelle session.

### Harnais pris en charge et matrice des capacités

WikiWiz classe les harnais en deux modes clairs rapportés tels quels par `wikiwiz doctor` : **Full Experience** (UI intégrée + outils MCP + hooks) et **Headless** (outils MCP + hooks, sans UI intégrée). Lorsqu'un hôte n'expose pas de hook natif ou de format de transcription local, WikiWiz se replie proprement sur les outils MCP et le `SKILL.md` canonique. Si vous utilisez un harnais **Headless** et souhaitez l'interface visuelle de lecture et d'Inbox, ouvrez le même projet dans n'importe quel hôte Full Experience (Antigravity, ChatGPT / Codex Desktop, DSH ou VS Code) en attendant le lanceur autonome `wikiwiz open`.

#### Full Experience (UI + MCP + Hooks)

| Harnais | Installation / Câblage | Outils MCP | Contexte Tour 1 | Garde-fous avant édition | Capture auto / Stop | Distillation des sessions | UI native |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Google Antigravity 2.0** (`antigravity`) | `wikiwiz install antigravity` | 6 outils MCP | Hook natif (`SessionStart`) | Hook natif (`PreToolUse`) | Hook natif (`Stop`) | Adaptateur natif | MCP App UI (`SEP-1865`) |
| **ChatGPT / Codex (Desktop & CLI)** (`codex`) | `wikiwiz install codex` | 6 outils MCP | Hook natif (`SessionStart`) | Hook natif (`PreToolUse`) | Hook natif (`Stop` + `SessionEnd`) | Adaptateur natif | MCP App UI (`SEP-1865` + OpenAI Extensions) |
| **DeepSeek Harness (DSH)** (`dsh`) | `wikiwiz-dsh-plugin` | En processus (6 outils) | Hook natif (en processus) | Hook natif (en processus) | Hook natif (`turn/end`) | Adaptateur natif | UI native (barre gauche) |
| **VS Code (Copilot Agent Mode)** (`vscode`) | `wikiwiz install vscode` + `.vsix` | 6 outils MCP | Hook natif (`SessionStart`) | Hook natif (`PreToolUse`) | Hook natif (`Stop`) | Non exposé par l'hôte | Extension VS Code (`.vsix`) |

#### Headless (MCP + Hooks, ou MCP + UI en chat sans épinglage latéral)

| Harnais | Installation / Câblage | Outils MCP | Contexte Tour 1 | Garde-fous avant édition | Capture auto / Stop | Distillation des sessions | UI native |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Claude Code (CLI)** (`claude-code`) | `wikiwiz install claude-code` | 6 outils MCP | Hook natif (`SessionStart`) | Hook natif (`PreToolUse`) | Hook natif (`Stop` + `SessionEnd`) | Adaptateur natif | Non exposé par l'hôte |
| **Claude Desktop (Chat & Code)** (`claude-desktop`) | `wikiwiz install claude-desktop` | 6 outils MCP | Repli MCP | Non exposé par l'hôte | Repli MCP | Non exposé par l'hôte | MCP App UI (en chat / panneau latéral ; pas d'épinglage) |
| **Grok Build Desktop (ex-Cursor)** (`cursor`) | `wikiwiz install cursor` | 6 outils MCP | Hook natif (`sessionStart`) | Hook natif (`preToolUse` + `beforeShellExecution`) | Hook natif (`stop` + `sessionEnd`) | Adaptateur natif (`CursorTranscriptAdapter`) | Non exposé par l'hôte |
| **Grok Build CLI** (`grok-build`) | `wikiwiz install grok-build` | 6 outils MCP | Hook natif (`SessionStart`) | Hook natif (`PreToolUse`) | Repli via skill | Non exposé par l'hôte | Non exposé par l'hôte |
| **AWS Kiro** (`kiro`) | `wikiwiz install kiro` | 6 outils MCP | Repli MCP | Hook natif (`PreToolUse`) | Hook natif (`AgentStop`) | Non exposé par l'hôte | Non exposé par l'hôte |

#### Cibles non prises en charge et obsolètes

- **Non pris en charge dans `v1.2.x` :** les sessions web/cloud **`claude.ai`** *(utilisez **Claude Desktop** via `wikiwiz install claude-desktop` ou **Claude Code CLI** via `wikiwiz install claude-code` en local)*, **`chatgpt.com`** sur le web *(utilisez **ChatGPT / Codex Desktop** avec `wikiwiz install codex` pour Full Experience)*, et les agents exclusivement cloud ne pouvant pas lancer de serveur MCP stdio local. Tout autre client MCP local peut se connecter manuellement via `wikiwiz mcp` (non pris en charge officiellement : ni installateur, ni hooks, ni UI).
- **Anciennes cibles CLI obsolètes** *(conservées pour rétrocompatibilité avec avertissement ; non prises en charge)* :
  - `windsurf` — **Devin** *(ex-Windsurf)* : écrit uniquement l'ancienne configuration `~/.codeium/windsurf/` ; non vérifié avec l'agent local natif de Devin Desktop.
  - `cline` — **Replit / Cline** *(ex-Cline, acquis par Replit en déc. 2026)* : écrit uniquement l'ancienne configuration Cline BYOK ; ne configure pas l'agent hébergé de Replit.
- **Supprimé :** **Roo Code** (fermé en mai 2026).

> Exécutez `wikiwiz doctor` (ou `wikiwiz doctor --json`) à tout moment pour auditer vos fichiers locaux et inspecter la `capabilityMatrix` hors ligne (`networkCalls: 0`). Comme `doctor` fonctionne hors ligne, redémarrez toujours votre hôte cible pour confirmer le chargement de WikiWiz.

---

## Commandes CLI principales

```sh
wikiwiz verify [--worktree | --ref <git-ref>] [--json]   # Vérification hors ligne du graphe en <1s
wikiwiz index [--worktree | --ref <git-ref>] [--json]    # Reconstruire les sidecars jetables .wikiwiz/*.sqlite
wikiwiz compile --scope <selector> [--budget <tokens>]   # ContextPack déterministe par portée
wikiwiz sweep [--if-dirty | --all-registered] [--json]   # Audit complet Sweeper (transcriptions, commits, dérive)
wikiwiz mcp [--ui-apps] [--workspace <path>]             # Serveur stdio MCP JSON-RPC 2.0 sans réseau
wikiwiz hook <session-start|pre-tool-use|post-tool-use|stop> --harness <name>
wikiwiz install <harness> [--dry-run] [--json]           # Câbler MCP, skills et hooks en portée utilisateur
wikiwiz doctor [--json]                                  # Audit hors ligne d'installation et des 7 piliers
wikiwiz sync                                             # Commit Git isolé limité à wiki/
wikiwiz workspace add <path> [--name <label>]            # Enregistrer un projet dans ~/.wikiwiz/registry.json
wikiwiz workspace rename <path-or-id> --name <label>     # Renommer le libellé d'un projet enregistré
wikiwiz workspace remove <path>                          # Désenregistrer un projet (ne supprime jamais les fichiers)
wikiwiz update [--check | --apply]                       # Vérifier les mises à jour ou mettre à niveau globalement
```

---

## Désinstallation

```sh
npm uninstall -g wikiwiz
```

- **Extensions éditeur et DSH :** Désinstallez **`wizmodget.wikiwiz-vscode`** depuis les extensions VS Code ou retirez **`wikiwiz-dsh-plugin`** dans DeepSeek Harness si installé.
- **Configuration des harnais :** Supprimez les entrées de serveur MCP, hooks et skills écrites par `wikiwiz install` dans le répertoire de configuration de votre harnais (ex. `~/.gemini/config/plugins/wikiwiz`, `~/.claude.json` & `~/.claude/settings.json`, `~/.codex/`, `~/.cursor/`, `~/.grok/`, `~/.kiro/`, ou `mcp.json` utilisateur VS Code & `~/.copilot/`), puis redémarrez l'hôte.
- **Vos fichiers locaux restent intacts :** La désinstallation ne supprime jamais vos documents Markdown (`wiki/` ou `~/.wikiwiz/vaults/`). Les index jetables (`.wikiwiz/*.sqlite`) et `~/.wikiwiz/` peuvent être supprimés à tout moment.

---

## Structure du dépôt

| Chemin | Rôle |
| --- | --- |
| `packages/cli/` | CLI npm autonome sans dépendance **`wikiwiz`** (embarque core, runtime, UI, MCP et `mcp-app.js`) |
| `packages/dsh-plugin/` | Paquet autonome sans dépendance **`wikiwiz-dsh-plugin`** pour DeepSeek Harness |
| `packages/vscode/` | Extension Code-OSS universelle empaquetée hors ligne en **`wikiwiz-vscode-1.2.0.vsix`** |
| `packages/core/` | Analyseur de graphe headless, compilateur, lecteur Git, sidecars SQLite, Harvester et Gardener (`private`) |
| `packages/runtime/` | Runtime d'espace de travail neutre, service RPC, 6 outils *pull-first* et garde-fous multi-harnais (`private`) |
| `packages/ui/` | Interface portable `WikiWebShell` partagée par DSH, Webview VS Code et `SEP-1865` MCP Apps (`private`) |
| `packages/mcp/` | Serveur stdio MCP JSON-RPC 2.0 sans dépendance et bundler `SEP-1865` MCP App (`private`) |
| `PRIVACY.md` | Politique complète zéro télémétrie, hors ligne et vérification passive de version |
| `CHANGELOG.md` | Historique des versions et notes de publication |

---

## Développement

Nécessite **Node.js `>= 22.16.0`** et **pnpm** :

```sh
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

Les tests s'exécutent 100% hors ligne sans appel réseau. Pour empaqueter aussi le `.vsix` VS Code localement :

```sh
pnpm --filter @wikiwiz/vscode build
```

---

## Licence

Sous licence **Apache License, Version 2.0** — voir [`LICENSE`](LICENSE) et [`NOTICE`](NOTICE).
