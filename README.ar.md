<!-- wikiwiz-readme-source-sha256: dec6e32763c498bc691143e9a9d5c1da1f498830c40a4309f4ad9999fc3fed1d -->
# WikiWiz by Wizmodget

[English](README.md) | [简体中文](README.zh-CN.md) | [हिन्दी](README.hi.md) | [Español](README.es.md) | [Français](README.fr.md) | **العربية** | [Deutsch](README.de.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Tiếng Việt](README.vi.md)

**ذاكرة مؤسسية مُجمَّعة ومدعومة بـ Git وضوابط حماية ذكية بأسلوب السحب عند الحاجة (Pull-First) لوكلاء البرمجة والمحررات.**

**مجاني 100% محلياً · Paid Tier: None · بدون حسابات · بدون مزامنة سحابية · صفر تتبع (Zero Telemetry).**

يعمل WikiWiz مباشرة داخل بيئة وكيل البرمجة لديك (خطافات دورة حياة أصلية + خادم MCP عبر stdio مدمج بدون شبكة)، مع واجهة مرئية مدمجة (نظرة عامة Home، محرر Markdown مرئي، مقارنات قبل/بعد في Inbox، وخريطة System flow) في البيئات الداعمة لـ **Full Experience**، ويعمل بوضع **Headless** (أدوات MCP وضوابط حماية بدون واجهة مدمجة) في أدوات سطر الأوامر والوكلاء. يحفظ القرارات الدائمة والمواصفات والثوابت والمزالق المعروفة كملفات Markdown عادية (منفصلة عن ملفات المشروع أو داخل مجلد `wiki/` في المستودع)، ويبني فهارس SQLite محلية قابلة لإعادة البناء (`.wikiwiz/*.sqlite`)، ويفرض ضوابط التحقق قبل التعديل من قاعدة كود محلية واحدة.

### استهلاك التوكنز ومعمارية السحب عند الحاجة (Pull-First)

- **6 أدوات MCP قياسية بأسلوب السحب عند الحاجة** (`wikiwiz_search`، `node_read`، `graph_impact`، `wikiwiz_check`، `wikiwiz_capture`، `proposals_submit`)، بالإضافة إلى أداة التشغيل الاختيارية `wikiwiz_open` لـ MCP App (`7` أدوات مرئية للنموذج مع `--ui-apps`؛ وأداتان داخليتان لواجهة التطبيق مخفيتان عبر `visibility: ["app"]`).
- **بدون تحميل مسبق ضخم:** خريطة الجولة الأولى بحد أقصى `<= 250` توكن عبر MCP (`<= 350` في DSH)، ونتائج بحث بنحو ~100 توكن، وقراءة متدرجة (`L0` نحو ~30 توكن، `L1` نحو ~200 توكن) قبل تحميل نص `L2` الكامل.

### دعم أصلي لـ 10 لغات في قاعدة المعرفة

يعمل WikiWiz بشكل أصلي للمستودعات المكتوبة بـ **الإنجليزية، الصينية المبسطة (`zh-CN`)، الهندية (`hi`)، الإسبانية (`es`)، الفرنسية (`fr`)، العربية (`ar`)، الألمانية (`de`)، اليابانية (`ja`)، الكورية (`ko`)، والفيتنامية (`vi`)** بدون الحاجة لأي محرك تقسيم كلمات خارجي أو ترحيل لقواعد البيانات:

- **بحث نصي كامل متعدد اللغات بدون تغيير مخطط DDL:** إسقاط SQLite FTS5 المدمج يطبّع اللغة العربية تلقائياً (إزالة التشكيل والمدّة، وتوحيد همزات الألف `أ إ آ` إلى `ا` والتاء المربوطة `ة` والألف المقصورة `ى`)، ويحفظ علامات التشكيل والربط في الهندية والعربية، ويدعم ثنائيات الأحرف الصينية واليابانية والكورية والمصطلحات المختلطة (`SQLite连接池`)، والبحث الفيتنامي بدون علامات نبرة (`dinh nghia du lieu` ← `định nghĩa dữ liệu`)، وتهجئات الألمانية (`Groesse`/`Uebersicht`/`Strasse`) والفرنسية (`coeur` ← `cœur`)، مع مقتطفات نظيفة من النص الأصلي.
- **قراءة عربية من اليمين إلى اليسار (RTL)، أمان IME، وذكاء اصطناعي بلغة مشروعك:** تُعرض النصوص العربية من اليمين إلى اليسار تلقائياً (`dir="auto"`) بينما تبقى كتل الكود ومسارات الملفات من اليسار إلى اليمين (`dir="ltr"`)؛ تحمي ضوابط `isComposing` المحرر ولوحة الأوامر أثناء الإدخال؛ وتكتب الإجابات الموثقة وملخصات Home ومسودات التهيئة وموجزات المراجعة تلقائياً بلغة مشروعك مع احتساب دقيق لعدد الكلمات عبر جميع أنظمة الكتابة في Unicode.

### مقارنة WikiWiz بالبدائل الشائعة

| الأسلوب | الحالة المعرفية والتسليم | علامات الاستبدال (Tombstones) | ضوابط `PreToolUse` | مقارنات Inbox وفحص Sweeper | محلي أولاً / التسعير |
| --- | --- | --- | --- | --- | --- |
| **WikiWiz by Wizmodget** | تمييز المعتمد عن المسودات وحالة التسليم | مدمجة (`superseded-by`، tombstones) | خطافات أصلية + بديل MCP | مقارنات قبل/بعد + تدقيق Sweeper مقابل الـ commits | **مجاني 100% محلياً** (`Paid Tier: None`، Apache-2.0) |
| **ملف `AGENTS.md` / `CLAUDE.md` مسطّح** | لا يوجد (ملف واحد مسطّح) | تعديل يدوي فقط | لا يوجد (توجيه نصي فقط) | لا يوجد | مجاني، لكن السياق يتضخم في كل جولة |
| **خوادم MCP لـ Markdown فقط** | إغراق كامل للملفات | لا يوجد | لا يوجد | لا يوجد | محلي، بدون حوكمة أو كشف للانحراف |
| **قواعد متجهات محلية / لوحة مستقلة** | مقاطع غير مهيكلة | لا يوجد | لا يوجد | تبويب متصفح منفصل | محلي، ضوضاء عالية بدون ثوابت الرسم البياني |
| **خدمات ذاكرة سحابية مدفوعة (SaaS)** | بإدارة المزوّد | متفاوت | لا يوجد داخل بيئة البرمجة المحلية | لوحة سحابية | باقات مدفوعة، مزامنة سحابية، حسابات إلزامية |
| **Confluence / Notion / Linear** | وثائق وتذاكر إدارة مشاريع | أرشفة يدوية | لا يوجد داخل بيئة البرمجة | واجهة ويب خارجية | خدمة سحابية مدفوعة منفصلة عن Git المحلي |

---

## ضمان الخصوصية والعمل دون اتصال

**بدون مزامنة سحابية. صفر تتبع.**

- **يعمل `wikiwiz mcp` و`wikiwiz hook` دون اتصال بنسبة 100%** دون أي طلبات شبكة صادرة.
- **صفر تتبع وصفر منارات `postinstall` في npm.** الحزم المنشورة خالية تماماً من التبعيات الخارجية في وقت التشغيل وخالية من أي اتصالات أثناء التثبيت.
- **فحص تحديثات خامل يحترم الخصوصية (قابل للتعطيل).** لإعلامك بتوفر إصدار أحدث، يتحقق تطبيق WikiWiz وأداة CLI التفاعلية من بيانات npm العامة (`GET https://registry.npmjs.org/wikiwiz/latest`) بحد أقصى مرة كل 4 ساعات دون أي معرفات مستخدم أو بيانات مشروع. يمكنك تعطيله في أي وقت من **Settings → Updates** أو عبر `WIKIWIZ_NO_UPDATE_CHECK=1` أو `DO_NOT_TRACK=1` أو `CI=true` أو `WIKIWIZ_NO_TELEMETRY=1`.
- **عدم جمع أي بيانات حساسة.** لا يجمع WikiWiz أبداً بيانات شخصية أو عناوين IP أو أسماء مستودعات أو مسارات ملفات أو كود مصدري.
- **ملف `.wikiwiz/telemetry.sqlite` المحلي يبقى على جهازك حصراً.** هو ملف SQLite محلي مُستبعد من Git داخل مساحة عملك لتسجيل تغطية الضوابط وعمليات Sweeper المحلية ولا يغادر جهازك أبداً.
- **مؤشرات توزيع خاملة فقط.** أرقام التنزيل والتثبيت تأتي حصراً من عدادات المنصات العامة (npm وVS Code Marketplace وOpen VSX وGitHub Releases/Traffic) وتحليلات بدون ملفات تعريف ارتباط على `wizmodget.com`.

اقرأ السياسة الكاملة في [`PRIVACY.md`](PRIVACY.md).

---

## البدء السريع

يتطلب **[Node.js](https://nodejs.org/en/download) `>= 22.16.0`** (يُنصح بـ Node 24+ LTS؛ يستخدم `node:sqlite` المدمج مع FTS5 بدون أي تبعيات npm خارجية في وقت التشغيل).

```sh
npm install -g wikiwiz

# ربط أدوات MCP ومهارة الجولة الأولى وخطافات دورة الحياة في بيئة وكيلك:
# Full Experience (واجهة + MCP + خطافات):
wikiwiz install antigravity   # Google Antigravity 2.0
wikiwiz install codex         # ChatGPT / Codex Desktop & CLI (ليس chatgpt.com)
wikiwiz install vscode        # VS Code (ثبّت أيضاً إضافة .vsix أدناه)
# (لمستخدمي DeepSeek Harness / DSH، ثبّت حزمة wikiwiz-dsh-plugin.)

# Headless (MCP + خطافات، أو MCP + واجهة داخل المحادثة بدون تثبيت بالشريط الجانبي):
wikiwiz install claude-code     # Claude Code CLI (خطافات + MCP + مهارة)
wikiwiz install claude-desktop  # Claude Desktop Chat و Code (واجهة MCP App داخل المحادثة؛ ليس claude.ai)
wikiwiz install cursor          # Grok Build Desktop، سابقاً Cursor (~/.cursor)
wikiwiz install grok-build      # Grok Build CLI/TUI (~/.grok)
wikiwiz install kiro            # AWS Kiro

# فحص الإعدادات المحلية وأدوات MCP والخطافات وتغطية الالتقاط دون اتصال
# (ثم أعد تشغيل التطبيق المضيف لتحميل WikiWiz):
wikiwiz doctor
```

> **ملاحظة:** ثبّت `wikiwiz` عالمياً (`npm install -g wikiwiz`) بدلاً من تشغيل `wikiwiz install` عبر `npx` / `pnpm dlx` المؤقتة لضمان ارتباط إعدادات الوكيل بمسار تنفيذي ثابت.

### ChatGPT / Codex Desktop (`wikiwiz install codex`)

يثبّت الأمر `wikiwiz install codex` إضافة WikiWiz المحلية (`wikiwiz@wikiwiz-local`) في `~/.codex` مع خطافات دورة الحياة والمهارات (ويشارك Codex CLI تلقائياً نفس خادم MCP والخطافات في الطرفية).

1. **أغلق تماماً ثم أعد فتح** تطبيق سطح المكتب ChatGPT / Codex (`⌘Q` على macOS).
2. افتح **More → WikiWiz** من الشريط الجانبي (أو افتح **WikiWiz** من تبويب **Open** داخل أي محادثة).
3. **لتثبيته في الشريط الجانبي:** انقر **More → Customize sidebar** وفعّل **WikiWiz** ليبقى ظاهراً بشكل دائم.

### Claude Desktop (`wikiwiz install claude-desktop`)

يضيف الأمر `wikiwiz install claude-desktop` خادم WikiWiz إلى `claude_desktop_config.json` (مع الحفاظ على تفضيلاتك وخوادم MCP الحالية) مع واجهة MCP App التفاعلية داخل المحادثة واختصارات قائمة `+`.

1. **أغلق تماماً ثم أعد فتح** Claude Desktop (`⌘Q` على macOS).
2. داخل أي محادثة **Chat** أو **Code**، اطلب من Claude **"Open WikiWiz"** (أو استخدم **`+` → Plugins → Open WikiWiz** / **Review WikiWiz Inbox**)، ويمكنك توسيع البطاقة إلى لوحة جانبية أو ملء الشاشة. نصيحة: ثبّت محادثة مفتوحة على WikiWiz (**`···` → Pin**) لإبقائه بنقرة واحدة في أعلى الشريط الجانبي لـ Claude.
3. *(اختياري لخطافات واستخلاص محادثات Claude Code)* شغّل أيضاً `wikiwiz install claude-code`.

> **ملاحظة:** لا يسمح Claude Desktop حالياً بتثبيت خوادم MCP المحلية في الشريط الجانبي الأيسر، لذا يبقى خارج فئة **Full Experience** رغم عرض الواجهة التفاعلية داخل المحادثة.

### واجهة محرر VS Code (`.vsix`)

ثبّت **`wizmodget.wikiwiz-vscode`** من VS Code Marketplace أو Open VSX أو ملف `.vsix` المرفق في [GitHub Releases](https://github.com/wizmodget/wikiwiz/releases) للحصول على الشريط الجانبي الأصلي ومساحة القراءة الكاملة (`WikiWiz: Open Workspace` أو أيقونة الكتاب في رأس الشريط الجانبي) ومحرر WYSIWYG ومراجعة مقترحات Inbox وخريطة System flow في **VS Code**.

> **ملاحظة الجلسة الأولى في VS Code:** إذا أبلغت أول جلسة وكيل بعد التثبيت مباشرة عن `MCP server "WikiWiz" is blocked by the managed policy`، أعد تحميل نافذة VS Code وابدأ جلسة جديدة.

### البيئات المدعومة ومصفوفة القدرات

يقسم WikiWiz البيئات إلى وضعين واضحين يُبلّغ عنهما حرفياً في `wikiwiz doctor`: **Full Experience** (واجهة مدمجة + أدوات MCP + خطافات) و**Headless** (أدوات MCP + خطافات بدون واجهة مدمجة). وعندما لا يوفّر المضيف خطاف دورة حياة أصلياً أو تنسيق محادثات محلياً، يعتمد WikiWiz بشفافية على أدوات MCP وملف `SKILL.md` القياسي. إذا كنت تستخدم بيئة **Headless** وترغب بالواجهة المرئية، افتح نفس المشروع في أي مضيف Full Experience (Antigravity أو ChatGPT / Codex Desktop أو DSH أو VS Code) حتى صدور مشغّل `wikiwiz open` المستقل.

#### Full Experience (واجهة + MCP + خطافات)

| البيئة (Harness) | التثبيت / الربط | أدوات MCP | سياق الجولة الأولى | ضوابط ما قبل التعديل | الالتقاط التلقائي / Stop | استخلاص المحادثات | الواجهة الأصلية |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Google Antigravity 2.0** (`antigravity`) | `wikiwiz install antigravity` | 6 أدوات MCP | خطاف أصلي (`SessionStart`) | خطاف أصلي (`PreToolUse`) | خطاف أصلي (`Stop`) | محوّل أصلي | واجهة MCP App (`SEP-1865`) |
| **ChatGPT / Codex (Desktop & CLI)** (`codex`) | `wikiwiz install codex` | 6 أدوات MCP | خطاف أصلي (`SessionStart`) | خطاف أصلي (`PreToolUse`) | خطاف أصلي (`Stop` + `SessionEnd`) | محوّل أصلي | واجهة MCP App (`SEP-1865` + OpenAI Extensions) |
| **DeepSeek Harness (DSH)** (`dsh`) | `wikiwiz-dsh-plugin` | داخل العملية (6 أدوات) | خطاف أصلي (داخل العملية) | خطاف أصلي (داخل العملية) | خطاف أصلي (`turn/end`) | محوّل أصلي | واجهة أصلية (شريط جانبي) |
| **VS Code (Copilot Agent Mode)** (`vscode`) | `wikiwiz install vscode` + `.vsix` | 6 أدوات MCP | خطاف أصلي (`SessionStart`) | خطاف أصلي (`PreToolUse`) | خطاف أصلي (`Stop`) | غير متاح من المضيف | إضافة VS Code (`.vsix`) |

#### Headless (MCP + خطافات، أو MCP + واجهة داخل المحادثة بدون تثبيت جانبي)

| البيئة (Harness) | التثبيت / الربط | أدوات MCP | سياق الجولة الأولى | ضوابط ما قبل التعديل | الالتقاط التلقائي / Stop | استخلاص المحادثات | الواجهة الأصلية |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Claude Code (CLI)** (`claude-code`) | `wikiwiz install claude-code` | 6 أدوات MCP | خطاف أصلي (`SessionStart`) | خطاف أصلي (`PreToolUse`) | خطاف أصلي (`Stop` + `SessionEnd`) | محوّل أصلي | غير متاح من المضيف |
| **Claude Desktop (Chat & Code)** (`claude-desktop`) | `wikiwiz install claude-desktop` | 6 أدوات MCP | بديل MCP | غير متاح من المضيف | بديل MCP | غير متاح من المضيف | واجهة MCP App (داخل المحادثة / لوحة جانبية؛ دون تثبيت جانبي) |
| **Grok Build Desktop (سابقاً Cursor)** (`cursor`) | `wikiwiz install cursor` | 6 أدوات MCP | خطاف أصلي (`sessionStart`) | خطاف أصلي (`preToolUse` + `beforeShellExecution`) | خطاف أصلي (`stop` + `sessionEnd`) | محوّل أصلي (`CursorTranscriptAdapter`) | غير متاح من المضيف |
| **Grok Build CLI** (`grok-build`) | `wikiwiz install grok-build` | 6 أدوات MCP | خطاف أصلي (`SessionStart`) | خطاف أصلي (`PreToolUse`) | بديل عبر Skill | غير متاح من المضيف | غير متاح من المضيف |
| **AWS Kiro** (`kiro`) | `wikiwiz install kiro` | 6 أدوات MCP | بديل MCP | خطاف أصلي (`PreToolUse`) | خطاف أصلي (`AgentStop`) | غير متاح من المضيف | غير متاح من المضيف |

#### الأهداف غير المدعومة والقديمة

- **غير مدعوم في `v1.2.x`:** جلسات الويب/السحابة **`claude.ai`** *(استخدم **Claude Desktop** عبر `wikiwiz install claude-desktop` أو **Claude Code CLI** عبر `wikiwiz install claude-code` محلياً)*، وموقع الويب **`chatgpt.com`** *(استخدم **ChatGPT / Codex Desktop** عبر `wikiwiz install codex` لتجربة Full Experience)*، والوكلاء السحابيون الذين لا يمكنهم تشغيل خوادم MCP stdio محلية. يمكن لأي عميل MCP محلي آخر الاتصال يدوياً عبر `wikiwiz mcp` (غير مدعوم رسمياً — بدون مثبّت أو خطافات أو واجهة).
- **أهداف CLI قديمة متوقفة** *(محتفظ بها للتوافق الرجعي مع تحذير؛ غير مدعومة رسمياً)*:
  - `windsurf` — **Devin** *(سابقاً Windsurf)*: يكتب إعدادات `~/.codeium/windsurf/` القديمة فقط؛ غير مُتحقق منه مع وكيل Devin Desktop المحلي.
  - `cline` — **Replit / Cline** *(سابقاً Cline، استحوذت عليها Replit في ديسمبر 2026)*: يكتب إعدادات Cline BYOK القديمة فقط ولا يهيئ وكيل Replit السحابي.
- **مُزال:** **Roo Code** (أُغلق في مايو 2026).

> نفّذ `wikiwiz doctor` (أو `wikiwiz doctor --json`) في أي وقت لتدقيق إعداداتك المحلية وفحص `capabilityMatrix` دون اتصال (`networkCalls: 0`). وبما أن `doctor` يعمل دون اتصال، أعد تشغيل التطبيق المضيف دائماً للتأكد من تحميل WikiWiz.

---

## أوامر CLI الأساسية

```sh
wikiwiz verify [--worktree | --ref <git-ref>] [--json]   # تحقق فوري دون اتصال من الرسم البياني
wikiwiz index [--worktree | --ref <git-ref>] [--json]    # إعادة بناء فهارس .wikiwiz/*.sqlite القابلة للحذف
wikiwiz compile --scope <selector> [--budget <tokens>]   # تجميع حزمة سياق حتمية حسب النطاق
wikiwiz sweep [--if-dirty | --all-registered] [--json]   # فحص Sweeper الكامل (السجلات والالتزامات والانحراف)
wikiwiz mcp [--ui-apps] [--workspace <path>]             # خادم stdio MCP JSON-RPC 2.0 بدون شبكة
wikiwiz hook <session-start|pre-tool-use|post-tool-use|stop> --harness <name>
wikiwiz install <harness> [--dry-run] [--json]           # ربط MCP والمهارات والخطافات في نطاق المستخدم
wikiwiz doctor [--json]                                  # تدقيق دون اتصال للتثبيت والركائز السبع
wikiwiz sync                                             # حفظ commit في Git لملفات wiki/ فقط بفهرس معزول
wikiwiz workspace add <path> [--name <label>]            # تسجيل مساحة عمل في ~/.wikiwiz/registry.json
wikiwiz workspace rename <path-or-id> --name <label>     # إعادة تسمية مساحة عمل مسجلة
wikiwiz workspace remove <path>                          # إلغاء تسجيل مساحة عمل (لا يحذف الملفات أبداً)
wikiwiz update [--check | --apply]                       # التحقق من التحديثات أو تطبيق ترقية عالمية
```

---

## إزالة التثبيت

```sh
npm uninstall -g wikiwiz
```

- **إضافات المحرر وDSH:** أزل **`wizmodget.wikiwiz-vscode`** من إضافات VS Code أو أزل **`wikiwiz-dsh-plugin`** من DeepSeek Harness إن كانت مثبتة.
- **إعدادات البيئات:** احذف إدخالات خادم MCP والخطافات والمهارات التي أنشأها `wikiwiz install` في مجلد إعدادات بيئتك (مثل `~/.gemini/config/plugins/wikiwiz` أو `~/.claude.json` و`~/.claude/settings.json` أو `~/.codex/` أو `~/.cursor/` أو `~/.grok/` أو `~/.kiro/` أو `mcp.json` الخاص بـ VS Code و`~/.copilot/`)، ثم أعد تشغيل المضيف.
- **ملفاتك المحلية تبقى آمنة:** إزالة التثبيت لا تحذف أبداً مستندات Markdown الخاصة بك (`wiki/` أو `~/.wikiwiz/vaults/`). ويمكن حذف الفهارس القابلة لإعادة البناء (`.wikiwiz/*.sqlite`) ومجلد `~/.wikiwiz/` في أي وقت.

---

## هيكل المستودع

| المسار | الدور |
| --- | --- |
| `packages/cli/` | أداة CLI المستقلة **`wikiwiz`** على npm بدون تبعيات (تضم core وruntime وUI وMCP و`mcp-app.js`) |
| `packages/dsh-plugin/` | حزمة **`wikiwiz-dsh-plugin`** المستقلة بدون تبعيات لـ DeepSeek Harness |
| `packages/vscode/` | إضافة Code-OSS الشاملة المُجمَّعة دون اتصال في **`wikiwiz-vscode-1.2.0.vsix`** |
| `packages/core/` | محلل الرسم البياني والمُجمِّع وقارئ Git وفهارس SQLite وHarvester وGardener (`private`) |
| `packages/runtime/` | بيئة تشغيل محايدة للمضيف وخدمة RPC و6 أدوات pull-first وضوابط الحماية (`private`) |
| `packages/ui/` | واجهة `WikiWebShell` المحمولة المشتركة بين DSH وVS Code و`SEP-1865` MCP Apps (`private`) |
| `packages/mcp/` | خادم stdio MCP JSON-RPC 2.0 بدون تبعيات ومُجمِّع `SEP-1865` MCP App (`private`) |
| `PRIVACY.md` | سياسة عدم التتبع والعمل دون اتصال وفحص التحديثات الخامل الكاملة |
| `CHANGELOG.md` | سجل الإصدارات وملاحظات التحديث للمستخدمين |

---

## التطوير

يتطلب **Node.js `>= 22.16.0`** و**pnpm**:

```sh
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

تعمل جميع الاختبارات دون اتصال بنسبة 100% دون أي طلبات شبكة. ولتجميع حزمة `.vsix` لـ VS Code محلياً أيضاً:

```sh
pnpm --filter @wikiwiz/vscode build
```

---

## الترخيص

مرخّص بموجب **Apache License, Version 2.0** — راجع [`LICENSE`](LICENSE) و[`NOTICE`](NOTICE).
