---
"@kilocode/cli": patch
"monster-coding-agent": patch
---

Keep the system prompt small when AGENTS.md instructions exceed the context budget: Kilo now points the agent at the files to read instead of sending everything, and the VS Code status bar shows a live token count with warning colors.
