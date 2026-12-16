---
"@kilocode/cli": patch
---

Stop skills from loading twice when you invoke one with a slash command and the model asks to load it again: the skill now arrives marked as already loaded, and a repeat load returns a short note instead of the full instructions again.
