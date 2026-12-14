---
"monster-coding-agent": patch
---

OpenRouter batch resume now runs pending tool calls after async backfill, matching connected batch turns. Set KILO_OPENROUTER_BATCH_AUTO_CONTINUE=1 to optionally continue the turn automatically when idle.