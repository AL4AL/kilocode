---
"monster-coding-agent": patch
"@kilocode/cli": patch
---

Stopping an active Goal or Mission now stops its whole subagent tree, including background agents, nested fan-out scripts, and session-owned background processes. Mission claims are moved to reconciliation immediately so an explicit resume can inspect interrupted work before continuing.
