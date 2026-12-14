---
"monster-coding-agent": minor
"@kilocode/cli": minor
---

Support multi-root workspaces in the VS Code sidebar: the agent sees every open folder at once (search, open files, and per-folder instruction files included), with a passive line above the prompt naming all folders — no folder to choose. Each chat still anchors its configuration and snapshot/undo to one folder, and edits outside every open folder still ask first.
