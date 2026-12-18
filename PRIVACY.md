# Privacy & Offline Policy

**Zero cloud sync. Zero runtime telemetry.**

WikiWiz by Wizmodget is a local-first knowledge engine and MCP server. It reads documentation and architectural guardrails across your local codebases, so the runtime is designed to make zero hidden network requests.

## 1. Zero Runtime Telemetry by Default

1. **`wikiwiz mcp` and `wikiwiz hook` run 100% offline.** Both commands make zero outbound network calls and never import or trigger release update checks.
2. **No silent phone-home or npm `postinstall` beacons.** Published packages (`wikiwiz`, `wikiwiz-dsh-plugin`, and the `wizmodget.wikiwiz-vscode` `.vsix` extension) ship with zero runtime npm dependencies, zero install-time scripts, and zero analytics pings or tracking beacons.
3. **No collection of sensitive workspace or user data.** WikiWiz never collects personally identifiable information (PII), stored IP addresses, repository names, file paths, or source code.
4. **Local sidecars stay strictly on disk.** `.wikiwiz/index.sqlite`, `.wikiwiz/staging.sqlite`, and `.wikiwiz/telemetry.sqlite` are disposable, local-only SQLite files (gitignored for in-repo vaults, or stored inside your managed vault directory under `~/.wikiwiz/`). `.wikiwiz/telemetry.sqlite` stores local session guardrail coverage and Sweeper run logs for your own workspace and is never transmitted off your machine.
5. **Optional Background AI & vault backup.** If you explicitly configure a personal API key, local Ollama model, or a private Git backup repository, WikiWiz uses only the endpoint and credentials you provide (stored write-only in your OS keychain / VS Code `SecretStorage` or your local Git credentials). None of those are enabled by default.

## 2. Opt-Out Passive Release Update Check

To let you know when bug fixes and new versions are released, the WikiWiz UI and interactive TTY CLI commands (`wikiwiz doctor`, `wikiwiz install`, `wikiwiz update`) perform one narrowly scoped, zero-tracking release check:

- **Enabled by default, easy to disable:** Toggle off **Automatic update checks** in **Settings → Updates**, or set any of `WIKIWIZ_NO_UPDATE_CHECK=1`, `DO_NOT_TRACK=1`, `CI=true`, or `WIKIWIZ_NO_TELEMETRY=1`. Automatic checks also skip in `--json` and non-TTY CLI invocations.
- **Zero custom servers and zero identifiers:** Checks send a plain, unauthenticated `GET https://registry.npmjs.org/wikiwiz/latest` request with no custom headers, no machine or user IDs, no workspace metadata, and no installed-version query parameters. Version comparison runs strictly locally.
- **Cached and fail-open:** Results are cached locally in `~/.wikiwiz/update-check.json` for 24 hours, time out quickly (`<= 2500ms`), and fail silently when offline.
- **Agent paths stay strictly offline:** `wikiwiz mcp` and `wikiwiz hook` never perform update checks.

## 3. Passive Distribution Metrics Only

Maintainers measure adoption strictly through aggregate, passive platform counters and cookieless website analytics — never from inside the WikiWiz runtime:

- **npm registry counters:** Aggregate downloads and 7-day per-version counts for `wikiwiz` and `wikiwiz-dsh-plugin`.
- **Editor marketplace counters:** Aggregate install/update counters from VS Code Marketplace and Open VSX for `wizmodget.wikiwiz-vscode`.
- **GitHub distribution & traffic counters:** Release asset `download_count`, stars/forks/issues, and aggregate Repository Traffic views/clones.
- **Cookieless website analytics:** Aggregate page views and visits on `wizmodget.com` with no cross-site tracking cookies.

Daily snapshots of these aggregate counters are archived by Maintainers in a separate **private** GitHub repository (never committed to the public `Wizmodget/wikiwiz` repository).

## 4. Future Policy Changes

Any future in-app telemetry would remain **off by default** (strict opt-in, displaying the exact payload before opt-in, and honoring `DO_NOT_TRACK=1`, `CI=true`, and `WIKIWIZ_NO_TELEMETRY=1`) and would require an explicit update to this policy.
