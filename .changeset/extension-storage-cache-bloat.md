---
"monster-coding-agent": patch
---

Keep extension global storage small: the CLI cache now uses the user's normal XDG cache directory instead of a folder inside VS Code globalStorage, where tool caches such as Bun's could grow to many gigabytes.
