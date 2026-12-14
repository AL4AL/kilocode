<p align="center">
  <a href="https://github.com/AL4AL/kilocode"><img width="250" alt="Monster Coding Agent logo" src="https://github.com/user-attachments/assets/bdb0c174-b9fd-40ad-a47b-f3aab9b54e8d" /></a>
</p>

<p align="center">
  <strong>Monster Coding Agent</strong> · <a href="FORK.md">built on Kilo Code</a>
</p>

<p align="center">Meet the final future state of coding agents, right here. Same Kilo engine — Monster ships integrations and fixes on an AL4AL cadence, still Kilo underneath.</p>

<p align="center">
  <a href="https://github.com/AL4AL/kilocode"><img src="https://raster.shields.io/badge/Source-AL4AL%2Fkilocode-111?style=flat&logo=github&logoColor=white" alt="AL4AL kilocode" height="20"></a>
  <a href="https://github.com/Kilo-Org/kilocode"><img src="https://raster.shields.io/badge/Upstream-Kilo--Org%2Fkilocode-111?style=flat&logo=github&logoColor=white" alt="Upstream" height="20"></a>
</p>

> Not affiliated with [Kilo-Org](https://github.com/Kilo-Org/kilocode). Marketplace npm/extension ids under `kilocode` are **upstream Kilo Code** (`kilocode.kilo-code`). Monster Coding Agent uses **`al4al.monster-coding-agent`** — install from a VSIX built from this repo. Details: [FORK.md](FORK.md).

## Monster Coding Agent vs upstream Kilo Code

Compared to [Kilo-Org/kilocode](https://github.com/Kilo-Org/kilocode) on the branch this fork tracks.

<p align="center">
  <img src="https://img.shields.io/badge/⚡_Feature-0ea5e9?style=flat-square" alt="Feature" />
  <img src="https://img.shields.io/badge/🔧_Fix-f59e0b?style=flat-square" alt="Fix" />
  <img src="https://img.shields.io/badge/✅_In_Surge-22c55e?style=flat-square" alt="Included in Monster Coding Agent" />
  <img src="https://img.shields.io/badge/❌_Upstream-94a3b8?style=flat-square" alt="Not in upstream" />
</p>

| Item | ![](https://img.shields.io/badge/Monster-Coding-Agent-7c3aed?style=flat-square) | ![](https://img.shields.io/badge/Upstream_Kilo-475569?style=flat-square) |
|---|---|:---:|
| ⚡ OpenRouter batch models (`*-batch`, async `POST /v1/batches`, poll, cancel) | ✅ | ❌ |
| ⚡ Batch session flow (`waiting_batch`, queue while polling, resume after reopen) | ✅ | ❌ |
| ⚡ Batch tool-loop dispatch (run tools in-process, then issue another batch step) | ✅ | ❌ |
| ⚡ **Chat** agent (conversation-only; no tools, MCP, skills, or soul prompt) | ✅ | ❌ |
| ⚡ Reasoning vs answer output budget guard (preflight before provider send) | ✅ | ❌ |
| ⚡ HTTP API: drop queued user message while `waiting_batch` | ✅ | ❌ |
| ⚡ VS Code batch UX (Batch badge, working indicator, resume hint, stop wiring) | ✅ | ❌ |
| ⚡ Docs: chat agent + batch models ([`chat-and-batch.md`](packages/kilo-docs/pages/code-with-ai/chat-and-batch.md)) | ✅ | ❌ |
| 🔧 Lazy `AppRuntime` in batch resume/status (ESM circular init / `httpapi-session` load failure) | ✅ | ❌ |
| 🔧 Emit batch tool results before `step-finish` / `finish` (tool loop no longer aborts at cleanup) | ✅ | ❌ |
| 🔧 Batch resume backfill for `tool_calls` after interrupted batch turns | ✅ | ❌ |

### Install Monster Coding Agent

Build and run from this repo ([CONTRIBUTING.md](/CONTRIBUTING.md)). CLI reports `+monster` in `kilo --version`. Package Monster Coding Agent for VS Code with `bun run snapshot:build` or `bun run package` under `packages/kilo-vscode/`, then **Extensions → Install from VSIX…**. Extension id: **`al4al.monster-coding-agent`** (separate activity bar, settings, and storage from upstream `kilocode.kilo-code`).

Monster Coding Agent is a **new extension id** (formerly Kilo Code Surge, `al4al.kilo-code-surge`): install it fresh and optionally uninstall the old Surge extension — both can coexist. Settings and keybindings carry over (internal `kilo-code-surge.new.*` prefixes are unchanged), and a first-run migration copies your sessions and auth from the legacy Surge storage. Upstream Kilo Code remains at `kilocode.kilo-code`.

<p align="center">
  English | <a href="translations/README.zh.md">简体中文</a> | <a href="translations/README.zht.md">繁體中文</a> | <a href="translations/README.ko.md">한국어</a> | <a href="translations/README.de.md">Deutsch</a> | <a href="translations/README.es.md">Español</a> | <a href="translations/README.fr.md">Français</a> | <a href="translations/README.it.md">Italiano</a> | <a href="translations/README.da.md">Dansk</a> | <a href="translations/README.ja.md">日本語</a> | <a href="translations/README.pl.md">Polski</a> | <a href="translations/README.ru.md">Русский</a> | <a href="translations/README.bs.md">Bosanski</a> | <a href="translations/README.ar.md">العربية</a> | <a href="translations/README.no.md">Norsk</a> | <a href="translations/README.br.md">Português (Brasil)</a> | <a href="translations/README.th.md">ไทย</a> | <a href="translations/README.tr.md">Türkçe</a> | <a href="translations/README.uk.md">Українська</a> | <a href="translations/README.bn.md">বাংলা</a> | <a href="translations/README.gr.md">Ελληνικά</a> | <a href="translations/README.vi.md">Tiếng Việt</a>
</p>

![Kilo-in-VS-Code-and-CLI](https://github.com/user-attachments/assets/0536ca59-ed81-4512-9e05-d186187a1b52)

---

## About the Kilo engine (shared with upstream)

Kilo Code is an AI coding agent that meets you everywhere you work: [VS Code](https://kilo.ai/landing/vs-code), [JetBrains](https://kilo.ai/features/jetbrains-native), and the [CLI](https://kilo.ai/cli). It's open source with open pricing. You pick from 500+ models, switch between them mid-task, and pay the model provider's rate with zero markup. No API keys required to start.

### Installation

Pick where you want to run Kilo.

<details open>
<summary><strong>VS Code</strong></summary>

<br>

Install the [Kilo Code extension](vscode:extension/kilocode.kilo-code) directly, or grab it from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=kilocode.Kilo-Code). Create an account and you'll have access to 500+ models including GPT-6 Astra, Claude Fable 5.1, Gemini 3.8 Flash, Grok 4.6, and DeepSeek V4.1 Flash, all at provider pricing.

</details>

<details open>
<summary><strong>CLI</strong></summary>

<br>

```bash
# npm
npm install -g @kilocode/cli

# curl
curl -fsSL https://kilo.ai/cli/install | bash

# pnpm
pnpm add -g @kilocode/cli

# bun
bun add -g @kilocode/cli

# Homebrew (macOS / Linux)
brew install Kilo-Org/tap/kilo

# Arch Linux (AUR)
paru -S kilo-bin
```

Then run `kilo` in any project directory to start.

</details>

<details>
<summary><strong>JetBrains</strong></summary>

<br>

Install the [Kilo Code plugin](https://plugins.jetbrains.com/plugin/28350-kilo-code) from the JetBrains Marketplace, or search "Kilo Code" in `Settings → Plugins` inside any JetBrains IDE.

</details>

<details>
<summary><strong>Cloud Agent</strong></summary>

<br>

Run Kilo from the web, no local machine needed, at [app.kilo.ai/cloud](https://app.kilo.ai/cloud).

</details>

<details>
<summary><strong>Code Reviews</strong></summary>

<br>

Set up automated AI code reviews on your pull requests at [app.kilo.ai/code-reviews](https://app.kilo.ai/code-reviews).

</details>

<details>
<summary>Install the CLI from GitHub Releases (binaries)</summary>

Download the latest binary from the [Releases page](https://github.com/Kilo-Org/kilocode/releases).

| Platform | Asset |
|---|---|
| Windows (most PCs) | `kilo-windows-x64.zip` |
| macOS (Apple Silicon) | `kilo-darwin-arm64.zip` |
| macOS (Intel) | `kilo-darwin-x64.zip` |
| Linux x64 | `kilo-linux-x64.tar.gz` |
| Linux ARM | `kilo-linux-arm64.tar.gz` |

Notes: `x64-baseline` is a compatibility build for older CPUs without AVX. `musl` is the statically linked build for Alpine or minimal Docker images without glibc. `kilo-vscode-*.vsix` is the VS Code extension package, not the CLI. `Source code` archives are for building from source.

</details>

### Agents

Kilo ships with specialized agents you switch between depending on the task. You can also build your own custom agents.

- **Code** - The default. Implements and edits code from natural language.
- **Plan** - Designs architecture and writes implementation plans before any code gets written.
- **Ask** - Answers questions about your codebase without touching any files.
- **Debug** - Troubleshoots and traces issues.
- **Chat** (Monster Coding Agent only) - Conversation with the model only; no tools or project automation prompts.

Learn more about [agents and custom agents](https://kilo.ai/docs/code-with-ai/agents/using-agents).

### What it does

- **Code generation** from natural language, across multiple files.
- **Self-checking** so the agent reviews and corrects its own work.
- **Terminal and browser control** to run commands and automate the web.
- **Kilo Marketplace** to install agents, skills, MCP servers, and plugins that extend what the agent can do.
- **500+ models** with mid-task switching, so you can match latency, cost, and reasoning to the job.

### Autonomous Mode (CI/CD)

Run `kilo run` with `--auto` for fully autonomous operation with no prompts, built for CI/CD pipelines:

```bash
kilo run --auto "run tests and fix any failures"
```

`--auto` auto-approves permission prompts unless a rule explicitly denies the action. Only use it in trusted environments.

### Documentation

For configuration and everything else, [head over to the docs](https://kilo.ai/docs).

### Contributing

**Monster Coding Agent (this repo):** PRs to [AL4AL/kilocode](https://github.com/AL4AL/kilocode). **Upstream Kilo:** [Kilo-Org/kilocode](https://github.com/Kilo-Org/kilocode) and [CONTRIBUTING.md](/CONTRIBUTING.md). See [FORK.md](FORK.md). See [RELEASING.md](RELEASING.md) for the VS Code extension and CLI release process, and [packages/kilo-jetbrains/RELEASING.md](packages/kilo-jetbrains/RELEASING.md) for the JetBrains plugin.

Please review our [Code of Conduct](/CODE_OF_CONDUCT.md) before getting involved.

### License

MIT. You're free to use, modify, and distribute this code, including commercially, as long as you keep the attribution and license notices. See [License](/LICENSE).

### FAQ

<details>
<summary>Where did Kilo CLI come from?</summary>

Kilo CLI is a fork of [OpenCode](https://github.com/anomalyco/opencode), enhanced to work within the Kilo agentic engineering platform.

</details>

---

**Join the community** [Discord](https://kilo.ai/discord) | [X](https://x.com/kilocode) | [Reddit](https://www.reddit.com/r/kilocode/)
