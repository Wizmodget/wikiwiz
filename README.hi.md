<!-- wikiwiz-readme-source-sha256: dec6e32763c498bc691143e9a9d5c1da1f498830c40a4309f4ad9999fc3fed1d -->
# WikiWiz by Wizmodget

[English](README.md) | [简体中文](README.zh-CN.md) | **हिन्दी** | [Español](README.es.md) | [Français](README.fr.md) | [العربية](README.ar.md) | [Deutsch](README.de.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Tiếng Việt](README.vi.md)

**कोडिंग एजेंट्स और एडिटर्स के लिए संकलित (compiled), Git-आधारित संगठनात्मक मेमोरी और पुल-फर्स्ट (pull-first) AI गार्डरेल्स।**

**लोकल रूप से 100% मुफ़्त · Paid Tier: None · कोई अकाउंट नहीं · कोई क्लाउड सिंक नहीं · शून्य टेलीमेट्री।**

WikiWiz सीधे आपके कोडिंग हार्नेस के भीतर चलता है (नेटिव लाइफसाइकल हुक्स + शून्य-नेटवर्क कॉम्पैक्ट stdio MCP सर्वर), **Full Experience** होस्ट्स पर नेटिव एम्बेडेड UI (Home ओवरव्यू, विज़ुअल Markdown एडिटर, Inbox Before/After डिफ़ और System flow मैप) देता है, और CLI व एजेंट-फर्स्ट हार्नेस पर **Headless** मोड में (MCP टूल्स + गार्डरेल्स, बिना बिल्ट-इन UI के) चलता है। यह स्थायी निर्णयों, स्पेक्स, इनवेरिएंट्स और लैंडमाइन्स को सादे Markdown के रूप में सहेजता है (या तो आपकी प्रोजेक्ट फ़ाइलों से अलग या आपके रिपॉज़िटरी के `wiki/` फ़ोल्डर में), डिस्पोज़ेबल लोकल SQLite इंडेक्स (`.wikiwiz/*.sqlite`) तैयार करता है, और एक ही लोकल कोडबेस से पुल-फर्स्ट गार्डरेल्स लागू करता है।

### टोकन फ़ुटप्रिंट और पुल-फर्स्ट आर्किटेक्चर

- **6 कैननिकल पुल-फर्स्ट MCP टूल्स** (`wikiwiz_search`, `node_read`, `graph_impact`, `wikiwiz_check`, `wikiwiz_capture`, `proposals_submit`), साथ में वैकल्पिक `wikiwiz_open` MCP App लॉन्चर (`--ui-apps` के साथ `7` मॉडल-फेसिंग टूल्स; `2` ऐप-ओनली UI RPC ब्रिज टूल्स `visibility: ["app"]` से छिपे रहते हैं)।
- **कोई बल्क प्रीलॉडिंग नहीं:** MCP पर `<= 250`-टोकन Turn-1 मैप (DSH में `<= 350`), ~100-टोकन सर्च हिट्स, और पूरा `L2` Markdown लोड करने से पहले स्तरित रीड्स (`L0` ~30 टोकन, `L1` ~200 टोकन)।

### नेटिव 10-भाषा नॉलेज बेस समर्थन

WikiWiz **अंग्रेज़ी, सरलीकृत चीनी (`zh-CN`), हिन्दी (`hi`), स्पैनिश (`es`), फ़्रेंच (`fr`), अरबी (`ar`), जर्मन (`de`), जापानी (`ja`), कोरियाई (`ko`) और वियतनामी (`vi`)** में लिखे रिपॉज़िटरी के लिए बिना किसी बाहरी टोकनाइज़र या डेटाबेस माइग्रेशन के नेटिव रूप से काम करता है:

- **ज़िरो-DDL बहुभाषी फुल-टेक्स्ट सर्च:** बिल्ट-इन SQLite FTS5 प्रोजेक्शन बिना स्पेस वाले CJK बाइग्राम और मिक्स्ड-स्क्रिप्ट टर्म्स (`SQLite连接池`) को हैंडल करता है, हिन्दी (देवनागरी) मात्राओं व हलंत और अरबी कंबाइनिंग मार्क्स को सुरक्षित रखता है, अरबी Alef/Teh Marbuta/tashkeel वेरिएंट्स को नॉर्मलाइज़ करता है, बिना स्वरचिह्न वाले वियतनामी (`dinh nghia du lieu` → `định nghĩa dữ liệu`), जर्मन `ß`/उमलाउट डाइग्राफ़ (`Groesse`/`Uebersicht`/`Strasse`) और फ़्रेंच लिगेचर (`coeur` → `cœur`) को साफ़ मूल स्निपेट्स के साथ मैच करता है।
- **IME सुरक्षा, RTL रीडिंग और भाषा-अनुरूप AI:** विज़ुअल एडिटर और Command Palette में `isComposing` गार्ड्स IME कंपोज़िशन के दौरान गलती से पैराग्राफ़ टूटने या समय से पहले सबमिट होने से रोकते हैं; अरबी गद्य दाएँ-से-बाएँ (`dir="auto"`) दिखता है जबकि कोड ब्लॉक और फ़ाइल पाथ बाएँ-से-दाएँ (`dir="ltr"`) रहते हैं; उद्धृत उत्तर, Home सारांश, ऑनबोर्डिंग ड्राफ़्ट और रिव्यू ब्रीफ़ स्वतः आपके प्रोजेक्ट की भाषा से मेल खाते हैं और सभी Unicode लिपियों में Home शब्द बजट सटीकता से गिनते हैं।

### WikiWiz की तुलना

| तरीका | एपिस्टेमिक स्टेटस व डिलीवरी | टॉम्बस्टोन व सुपरसेशन | `PreToolUse` गार्डरेल्स | Inbox डिफ़ व Sweeper ड्रिफ्ट | लोकल-फर्स्ट / कीमत |
| --- | --- | --- | --- | --- | --- |
| **WikiWiz by Wizmodget** | स्वीकृत बनाम ड्राफ़्ट, डिलीवरी स्टेट | बिल्ट-इन (`superseded-by`, tombstones) | नेटिव हुक्स + MCP फ़ॉलबैक | Before/After डिफ़ + Sweeper कमिट-ड्रिफ्ट ऑडिट | **लोकल रूप से 100% मुफ़्त** (`Paid Tier: None`, Apache-2.0) |
| **फ़्लैट `AGENTS.md` / `CLAUDE.md`** | कोई नहीं (एक फ़्लैट फ़ाइल) | केवल मैनुअल संपादन | कोई नहीं (केवल प्रॉम्प्ट) | कोई नहीं | मुफ़्त, लेकिन हर टर्न में कॉन्टेक्स्ट बढ़ता है |
| **सादे-Markdown MCPs** | कच्ची फ़ाइल डंप | कोई नहीं | कोई नहीं | कोई नहीं | लोकल, पर गवर्नेंस या ड्रिफ्ट ऑडिट नहीं |
| **लोकल वेक्टर / डैशबोर्ड MCPs** | असंरचित चंक्स | कोई नहीं | कोई नहीं | अलग ब्राउज़र टैब | लोकल, ग्राफ़ इनवेरिएंट्स बिना अधिक शोर |
| **होस्टेड मेमोरी SaaS** | वेंडर-प्रबंधित | अलग-अलग | लोकल हार्नेस में नहीं | क्लाउड डैशबोर्ड | पेड टियर, क्लाउड सिंक, अकाउंट आवश्यक |
| **Confluence / Notion / Linear** | ह्यूमन PM डॉक्स / टिकट्स | मैनुअल आर्काइविंग | कोडिंग हार्नेस में नहीं | बाहरी वेब UI | पेड SaaS, लोकल Git से अलग |

---

## गोपनीयता और ऑफ़लाइन गारंटी

**कोई क्लाउड सिंक नहीं। शून्य टेलीमेट्री।**

- **`wikiwiz mcp` और `wikiwiz hook` 100% ऑफ़लाइन चलते हैं** और कोई आउटबाउंड नेटवर्क कॉल नहीं करते।
- **शून्य टेलीमेट्री और शून्य npm `postinstall` बीकन।** प्रकाशित पैकेज बिना किसी रनटाइम npm डिपेंडेंसी और बिना इंस्टॉल-टाइम नेटवर्क कॉलबैक के आते हैं।
- **गोपनीयता-सम्मानजनक पैसिव अपडेट जाँच (ऑप्ट-आउट)।** नए वर्ज़न की सूचना देने के लिए WikiWiz UI और इंटरैक्टिव CLI हर 4 घंटे में अधिकतम एक बार सार्वजनिक npm मेटाडेटा (`GET https://registry.npmjs.org/wikiwiz/latest`) जाँचते हैं — बिना किसी यूज़र ID, वर्ज़न पैरामीटर या वर्कस्पेस डेटा के। आप इसे कभी भी **Settings → Updates** या `WIKIWIZ_NO_UPDATE_CHECK=1`, `DO_NOT_TRACK=1`, `CI=true`, या `WIKIWIZ_NO_TELEMETRY=1` से बंद कर सकते हैं।
- **किसी भी संवेदनशील डेटा का संग्रह नहीं।** WikiWiz कभी भी PII, IP पते, रिपॉज़िटरी नाम, फ़ाइल पाथ या सोर्स कोड एकत्र नहीं करता।
- **लोकल `.wikiwiz/telemetry.sqlite` पूरी तरह डिस्क पर रहता है।** यह आपके वर्कस्पेस के भीतर एक gitignored लोकल SQLite फ़ाइल है जो सत्र गार्डरेल कवरेज और लोकल Sweeper रन रिकॉर्ड करती है — यह कभी आपकी मशीन से बाहर नहीं भेजी जाती।
- **केवल पैसिव डिस्ट्रीब्यूशन मेट्रिक्स।** डाउनलोड और इंस्टॉल संख्या केवल सार्वजनिक/मेंटेनर रजिस्ट्री काउंटर (npm, VS Code Marketplace, Open VSX, GitHub Releases/Traffic) और `wizmodget.com` पर कुकी-रहित एनालिटिक्स से आती है।

पूरी नीति [`PRIVACY.md`](PRIVACY.md) में पढ़ें।

---

## त्वरित शुरुआत (Quick Start)

इसके लिए **[Node.js](https://nodejs.org/en/download) `>= 22.16.0`** आवश्यक है (Node 24+ LTS अनुशंसित; यह Node के बिल्ट-इन `node:sqlite` और FTS5 का उपयोग करता है — शून्य बाहरी रनटाइम npm डिपेंडेंसी)।

```sh
npm install -g wikiwiz

# अपने हार्नेस में WikiWiz MCP टूल्स, Turn-1 स्किल और लाइफसाइकल हुक्स जोड़ें:
# Full Experience (UI + MCP + हुक्स):
wikiwiz install antigravity   # Google Antigravity 2.0
wikiwiz install codex         # ChatGPT / Codex Desktop & CLI (chatgpt.com नहीं)
wikiwiz install vscode        # VS Code (नीचे दिया .vsix एक्सटेंशन भी इंस्टॉल करें)
# (DeepSeek Harness / DSH के लिए wikiwiz-dsh-plugin इंस्टॉल करें।)

# Headless (MCP + हुक्स, या बिना साइडबार पिन के इन-चैट UI):
wikiwiz install claude-code     # Claude Code CLI (हुक्स + MCP + स्किल)
wikiwiz install claude-desktop  # Claude Desktop Chat & Code (इन-चैट MCP App UI; claude.ai नहीं)
wikiwiz install cursor          # Grok Build Desktop, पूर्व में Cursor (~/.cursor)
wikiwiz install grok-build      # Grok Build CLI/TUI (~/.grok)
wikiwiz install kiro            # AWS Kiro

# लोकल कॉन्फ़िग वायरिंग, MCP टूल्स, हुक्स और कैप्चर कवरेज ऑफ़लाइन जाँचें
# (फिर WikiWiz लोड करने के लिए अपने टार्गेट होस्ट को रीस्टार्ट करें):
wikiwiz doctor
```

> **नोट:** अस्थायी `npx` / `pnpm dlx` कैश के बजाय `wikiwiz` को ग्लोबल रूप से (`npm install -g wikiwiz`) इंस्टॉल करें ताकि हार्नेस कॉन्फ़िग एक स्थिर निष्पादन योग्य पाथ की ओर इशारा करें।

### ChatGPT / Codex Desktop (`wikiwiz install codex`)

`wikiwiz install codex` लोकल WikiWiz प्लगइन (`wikiwiz@wikiwiz-local`) के साथ लाइफसाइकल हुक्स और स्किल्स को `~/.codex` में इंस्टॉल करता है (Codex CLI टर्मिनल में इसी प्लगइन के MCP सर्वर और हुक्स को साझा करता है)।

1. ChatGPT / Codex डेस्कटॉप ऐप को **पूरी तरह बंद करें और फिर से खोलें** (macOS पर `⌘Q`)।
2. बाएँ साइडबार में **More → WikiWiz** खोलें (या किसी भी थ्रेड के **Open** टैब से **WikiWiz** खोलें)।
3. **बाएँ साइडबार में पिन करें:** **More → Customize sidebar** पर क्लिक करें और **WikiWiz** को चालू करें ताकि यह हमेशा शीर्ष स्तर पर पिन रहे।

### Claude Desktop (`wikiwiz install claude-desktop`)

`wikiwiz install claude-desktop` आपकी मौजूदा सेटिंग्स और MCP सर्वरों को सुरक्षित रखते हुए `claude_desktop_config.json` में WikiWiz जोड़ता है और इन-चैट / साइड-पैनल MCP App UI तथा `+` मेनू शॉर्टकट उपलब्ध कराता है।

1. Claude Desktop को **पूरी तरह बंद करें और फिर से खोलें** (macOS पर `⌘Q`)।
2. किसी भी **Chat** या **Code** वार्तालाप में Claude से **"Open WikiWiz"** कहें (या **`+` → Plugins → Open WikiWiz** / **Review WikiWiz Inbox** चुनें) और साइड पैनल या फ़ुलस्क्रीन के लिए कार्ड का विस्तार करें। टिप: खुले WikiWiz वाले चैट को पिन करें (**`···` → Pin**) ताकि वह Claude के साइडबार में सबसे ऊपर 1-क्लिक में उपलब्ध रहे।
3. *(Claude Code हुक्स और ट्रांसक्रिप्ट के लिए वैकल्पिक)* साथ में `wikiwiz install claude-code` भी चलाएँ।

> **नोट:** चूँकि Claude Desktop लोकल stdio MCP सर्वरों को बाएँ साइडबार में पिन करने की अनुमति नहीं देता, इसलिए संवाद में UI दिखाने के बावजूद यह **Full Experience** के बाहर रहता है।

### VS Code एडिटर UI (`.vsix`)

**VS Code** में नेटिव साइडबार और फुल-टैब रीडिंग वर्कस्पेस (`WikiWiz: Open Workspace` या साइडबार हेडर में बुक आइकन), WYSIWYG एडिटर, Inbox प्रपोज़ल रिव्यू और System flow ग्राफ़ के लिए VS Code Marketplace, Open VSX या [GitHub Releases](https://github.com/wizmodget/wikiwiz/releases) से **`wizmodget.wikiwiz-vscode`** इंस्टॉल करें।

> **VS Code पहले सत्र के लिए नोट:** यदि इंस्टॉल के तुरंत बाद पहले एजेंट सत्र में `MCP server "WikiWiz" is blocked by the managed policy` दिखे, तो VS Code विंडो रीलोड करें और नया सत्र शुरू करें।

### समर्थित हार्नेस और क्षमता मैट्रिक्स

WikiWiz हार्नेस को दो स्पष्ट मोड में बाँटता है जो `wikiwiz doctor` द्वारा जस के तस दिखाए जाते हैं: **Full Experience** (एम्बेडेड UI + MCP टूल्स + हुक्स) और **Headless** (MCP टूल्स + हुक्स, बिना बिल्ट-इन UI के)। जहाँ होस्ट नेटिव लाइफसाइकल हुक या लोकल ट्रांसक्रिप्ट फ़ॉर्मेट नहीं देता, वहाँ WikiWiz ईमानदारी से MCP टूल्स और कैननिकल `SKILL.md` पर फ़ॉलबैक करता है। यदि आप **Headless** हार्नेस उपयोग करते हैं और विज़ुअल रीडिंग/Inbox UI चाहते हैं, तो स्टैंडअलोन `wikiwiz open` लॉन्चर आने तक उसी प्रोजेक्ट को किसी भी Full Experience होस्ट (Antigravity, ChatGPT / Codex Desktop, DSH या VS Code) में खोलें।

#### Full Experience (UI + MCP + हुक्स)

| हार्नेस | इंस्टॉल / वायरिंग | MCP टूल्स | Turn-1 कॉन्टेक्स्ट | प्री-एडिट गार्डरेल्स | ऑटो-कैप्चर / Stop | ट्रांसक्रिप्ट डिस्टिल | नेटिव UI |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Google Antigravity 2.0** (`antigravity`) | `wikiwiz install antigravity` | 6 MCP टूल्स | नेटिव हुक (`SessionStart`) | नेटिव हुक (`PreToolUse`) | नेटिव हुक (`Stop`) | नेटिव एडॉप्टर | MCP App UI (`SEP-1865`) |
| **ChatGPT / Codex (Desktop & CLI)** (`codex`) | `wikiwiz install codex` | 6 MCP टूल्स | नेटिव हुक (`SessionStart`) | नेटिव हुक (`PreToolUse`) | नेटिव हुक (`Stop` + `SessionEnd`) | नेटिव एडॉप्टर | MCP App UI (`SEP-1865` + OpenAI Extensions) |
| **DeepSeek Harness (DSH)** (`dsh`) | `wikiwiz-dsh-plugin` | इन-प्रोसेस (6 टूल्स) | नेटिव हुक (इन-प्रोसेस) | नेटिव हुक (इन-प्रोसेस) | नेटिव हुक (`turn/end`) | नेटिव एडॉप्टर | नेटिव UI (बायाँ साइडबार) |
| **VS Code (Copilot Agent Mode)** (`vscode`) | `wikiwiz install vscode` + `.vsix` | 6 MCP टूल्स | नेटिव हुक (`SessionStart`) | नेटिव हुक (`PreToolUse`) | नेटिव हुक (`Stop`) | होस्ट द्वारा उपलब्ध नहीं | VS Code एक्सटेंशन (`.vsix`) |

#### Headless (MCP + हुक्स, या बिना साइडबार पिन के इन-चैट UI)

| हार्नेस | इंस्टॉल / वायरिंग | MCP टूल्स | Turn-1 कॉन्टेक्स्ट | प्री-एडिट गार्डरेल्स | ऑटो-कैप्चर / Stop | ट्रांसक्रिप्ट डिस्टिल | नेटिव UI |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Claude Code (CLI)** (`claude-code`) | `wikiwiz install claude-code` | 6 MCP टूल्स | नेटिव हुक (`SessionStart`) | नेटिव हुक (`PreToolUse`) | नेटिव हुक (`Stop` + `SessionEnd`) | नेटिव एडॉप्टर | होस्ट द्वारा उपलब्ध नहीं |
| **Claude Desktop (Chat & Code)** (`claude-desktop`) | `wikiwiz install claude-desktop` | 6 MCP टूल्स | MCP फ़ॉलबैक | होस्ट द्वारा उपलब्ध नहीं | MCP फ़ॉलबैक | होस्ट द्वारा उपलब्ध नहीं | MCP App UI (इन-चैट / साइड पैनल; कोई साइडबार पिन नहीं) |
| **Grok Build Desktop (पूर्व में Cursor)** (`cursor`) | `wikiwiz install cursor` | 6 MCP टूल्स | नेटिव हुक (`sessionStart`) | नेटिव हुक (`preToolUse` + `beforeShellExecution`) | नेटिव हुक (`stop` + `sessionEnd`) | नेटिव एडॉप्टर (`CursorTranscriptAdapter`) | होस्ट द्वारा उपलब्ध नहीं |
| **Grok Build CLI** (`grok-build`) | `wikiwiz install grok-build` | 6 MCP टूल्स | नेटिव हुक (`SessionStart`) | नेटिव हुक (`PreToolUse`) | स्किल फ़ॉलबैक | होस्ट द्वारा उपलब्ध नहीं | होस्ट द्वारा उपलब्ध नहीं |
| **AWS Kiro** (`kiro`) | `wikiwiz install kiro` | 6 MCP टूल्स | MCP फ़ॉलबैक | नेटिव हुक (`PreToolUse`) | नेटिव हुक (`AgentStop`) | होस्ट द्वारा उपलब्ध नहीं | होस्ट द्वारा उपलब्ध नहीं |

#### असमर्थित और डेप्रिकेटेड टार्गेट्स

- **`v1.2.x` में असमर्थित:** **`claude.ai`** वेब/क्लाउड सत्र *(लोकल उपयोग के लिए `wikiwiz install claude-desktop` या `wikiwiz install claude-code` चलाएँ)*, **`chatgpt.com`** वेब *(Full Experience के लिए `wikiwiz install codex` के साथ **ChatGPT / Codex Desktop** उपयोग करें)*, और क्लाउड-ओनली एजेंट्स जो लोकल stdio MCP सर्वर नहीं चला सकते। कोई भी अन्य लोकल MCP क्लाइंट `wikiwiz mcp` से मैनुअल रूप से जुड़ सकता है (आधिकारिक समर्थन नहीं — कोई इंस्टॉलर, हुक्स या UI नहीं)।
- **डेप्रिकेटेड लिगेसी CLI टार्गेट्स** *(चेतावनी के साथ बैकवर्ड कम्पैटिबिलिटी के लिए रखे गए; असमर्थित)*:
  - `windsurf` — **Devin** *(पूर्व में Windsurf)*: केवल पुराना `~/.codeium/windsurf/` कॉन्फ़िग लिखता है; Devin Desktop के नेटिव लोकल एजेंट पर सत्यापित नहीं।
  - `cline` — **Replit / Cline** *(पूर्व में Cline, दिसंबर 2026 में Replit द्वारा अधिग्रहित)*: केवल पुराना Cline BYOK कॉन्फ़िग लिखता है; Replit के होस्टेड Agent को कॉन्फ़िगर नहीं करता।
- **हटाया गया:** **Roo Code** (मई 2026 में बंद)।

> अपनी लोकल कॉन्फ़िग फ़ाइलों का ऑडिट करने और `capabilityMatrix` को ऑफ़लाइन (`networkCalls: 0`) देखने के लिए कभी भी `wikiwiz doctor` (या `wikiwiz doctor --json`) चलाएँ। चूँकि `doctor` ऑफ़लाइन चलता है, इसलिए WikiWiz लोड हुआ या नहीं यह पुष्टि करने के लिए अपने टार्गेट होस्ट को हमेशा रीस्टार्ट करें।

---

## मुख्य CLI कमांड्स

```sh
wikiwiz verify [--worktree | --ref <git-ref>] [--json]   # सब-सेकंड ऑफ़लाइन ग्राफ़ सत्यापन
wikiwiz index [--worktree | --ref <git-ref>] [--json]    # डिस्पोज़ेबल .wikiwiz/*.sqlite साइडकार रीबिल्ड करें
wikiwiz compile --scope <selector> [--budget <tokens>]   # डिटरमिनिस्टिक स्कोप-बाउंड ContextPack
wikiwiz sweep [--if-dirty | --all-registered] [--json]   # पूर्ण Sweeper ऑडिट (ट्रांसक्रिप्ट, कमिट, ड्रिफ़्ट)
wikiwiz mcp [--ui-apps] [--workspace <path>]             # शून्य-नेटवर्क stdio MCP JSON-RPC 2.0 सर्वर
wikiwiz hook <session-start|pre-tool-use|post-tool-use|stop> --harness <name>
wikiwiz install <harness> [--dry-run] [--json]           # यूज़र स्कोप में MCP, स्किल्स और हुक्स जोड़ें
wikiwiz doctor [--json]                                  # ऑफ़लाइन इंस्टॉल व 7-पिलर कैप्चर ऑडिट
wikiwiz sync                                             # आइसोलेटेड-इंडेक्स केवल wiki/ Git कमिट
wikiwiz workspace add <path> [--name <label>]            # ~/.wikiwiz/registry.json में वर्कस्पेस रजिस्टर करें
wikiwiz workspace rename <path-or-id> --name <label>     # रजिस्टर वर्कस्पेस का डिस्प्ले नाम बदलें
wikiwiz workspace remove <path>                          # वर्कस्पेस अनरजिस्टर करें (फ़ाइलें कभी डिलीट नहीं होतीं)
wikiwiz update [--check | --apply]                       # अपडेट जाँचें या ग्लोबल अपग्रेड लागू करें
```

---

## अनइंस्टॉल (Uninstall)

```sh
npm uninstall -g wikiwiz
```

- **एडिटर व DSH प्लगइन्स:** यदि इंस्टॉल हों, तो VS Code Extensions से **`wizmodget.wikiwiz-vscode`** अनइंस्टॉल करें या DeepSeek Harness में **`wikiwiz-dsh-plugin`** हटाएँ।
- **हार्नेस कॉन्फ़िग वायरिंग:** अपने हार्नेस कॉन्फ़िग डायरेक्टरी (जैसे `~/.gemini/config/plugins/wikiwiz`, `~/.claude.json` व `~/.claude/settings.json`, `~/.codex/`, `~/.cursor/`, `~/.grok/`, `~/.kiro/`, या VS Code यूज़र `mcp.json` व `~/.copilot/`) से `wikiwiz install` द्वारा लिखी गई `wikiwiz` MCP सर्वर, हुक और स्किल एंट्री हटाएँ और होस्ट रीस्टार्ट करें।
- **लोकल फ़ाइलें सुरक्षित रहती हैं:** अनइंस्टॉल करने से आपके सादे Markdown डॉक्स (`wiki/` या `~/.wikiwiz/vaults/`) कभी डिलीट नहीं होते। आवश्यकता न रहने पर डिस्पोज़ेबल लोकल इंडेक्स (`.wikiwiz/*.sqlite`) और `~/.wikiwiz/` को आप कभी भी हटा सकते हैं।

---

## रिपॉज़िटरी संरचना

| पाथ | भूमिका |
| --- | --- |
| `packages/cli/` | स्टैंडअलोन शून्य-डिपेंडेंसी **`wikiwiz`** npm CLI (core, runtime, UI, MCP व `mcp-app.js` बंडल सहित) |
| `packages/dsh-plugin/` | DeepSeek Harness के लिए स्टैंडअलोन शून्य-डिपेंडेंसी **`wikiwiz-dsh-plugin`** पैकेज |
| `packages/vscode/` | **`wikiwiz-vscode-1.2.0.vsix`** में ऑफ़लाइन पैकेज किया गया यूनिवर्सल Code-OSS एक्सटेंशन |
| `packages/core/` | हेडलेस ग्राफ़ पार्सर, कंपाइलर, Git ऑब्जेक्ट रीडर, SQLite साइडकार, Harvester व Gardener (`private`) |
| `packages/runtime/` | होस्ट-न्यूट्रल वर्कस्पेस रनटाइम, RPC सर्विस, 6 पुल-फर्स्ट टूल्स व क्रॉस-हार्नेस गार्डरेल्स (`private`) |
| `packages/ui/` | DSH, VS Code वेबव्यू और `SEP-1865` MCP Apps द्वारा साझा पोर्टेबल `WikiWebShell` UI (`private`) |
| `packages/mcp/` | शून्य-डिपेंडेंसी JSON-RPC 2.0 stdio MCP सर्वर और `SEP-1865` MCP App बंडलर (`private`) |
| `PRIVACY.md` | संपूर्ण शून्य-टेलीमेट्री, ऑफ़लाइन और पैसिव अपडेट जाँच नीति |
| `CHANGELOG.md` | यूज़र-फेसिंग रिलीज़ इतिहास और पैच नोट्स |

---

## डेवलपमेंट

**Node.js `>= 22.16.0`** और **pnpm** आवश्यक हैं:

```sh
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

सभी टेस्ट 100% ऑफ़लाइन और बिना किसी नेटवर्क कॉल के चलते हैं। लोकल रूप से VS Code `.vsix` पैकेज करने के लिए:

```sh
pnpm --filter @wikiwiz/vscode build
```

---

## लाइसेंस

**Apache License, Version 2.0** के अंतर्गत लाइसेंस प्राप्त — [`LICENSE`](LICENSE) और [`NOTICE`](NOTICE) देखें।
