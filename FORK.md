# Monster Coding Agent

**Monster Coding Agent** is an [AL4AL](https://github.com/AL4AL) distribution of [Kilo Code](https://github.com/Kilo-Org/kilocode): one engine, extra integrations and fixes on our cadence, while we track upstream. Meet the final future state of coding agents, right here.

| Name | Meaning |
|---|---|
| **Monster Coding Agent** | Full product name in docs and the VS Code marketplace title when you publish a Monster build |
| **Monster** | Short label in CLI version strings and casual references |
| **Kilo Code** | The upstream project; Monster does not replace it |

Monster Coding Agent was formerly Kilo Code Surge (`al4al.kilo-code-surge`). The rebrand uses a new extension id, `al4al.monster-coding-agent`; a first-run migration copies sessions and auth from the legacy Surge global storage, and internal command/settings prefixes (`kilo-code-surge.new.*`) are unchanged so existing settings and keybindings carry over.

## Lineage

- Upstream: [Kilo-Org/kilocode](https://github.com/Kilo-Org/kilocode)
- This fork: [AL4AL/kilocode](https://github.com/AL4AL/kilocode)
- OpenCode lineage (Kilo CLI) is unchanged; see the root README FAQ.

Monster-specific code lives under `packages/opencode/src/kilocode/` and in marked `kilocode_change` hunks in shared files.

## Install

Build from this repository (see [CONTRIBUTING.md](./CONTRIBUTING.md)) or install a Monster VSIX. Official Marketplace packages from Kilo-Org are **upstream Kilo Code** (`kilocode.kilo-code`), not Monster.

Prebuilt VSIX assets are on [Releases](https://github.com/AL4AL/kilocode/releases): `monster-coding-agent-<version>-linux-x64.vsix` (Linux x64) and `monster-coding-agent-<version>-win32-x64.vsix` (Windows x64). Install them in VS Code 1.105.1+ via **Extensions → `...` → Install from VSIX…**.

| Monster VS Code extension id | Publisher | Package name |
|---|---|---|
| `al4al.monster-coding-agent` | `al4al` | `monster-coding-agent` |

You can install Monster Coding Agent alongside upstream Kilo Code (and alongside the legacy Surge extension); settings, commands, and storage are namespaced separately (`kilo-code-surge.*` internal ids are kept intentionally — see above).

## Contributing

- **Monster-only features:** open PRs on AL4AL/kilocode.
- **Changes that belong in core Kilo:** contribute to Kilo-Org/kilocode; we merge upstream regularly.

## Trademark and attribution

Kilo and Kilo Code are used here to identify the upstream project. Monster Coding Agent is built on Kilo Code and is not affiliated with Kilo-Org. Keep upstream copyright and MIT license notices intact.
