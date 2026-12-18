---
"@kilocode/cli": patch
"monster-coding-agent": patch
---

Prevent duplicate OpenRouter batch charges after transient errors or a later retry/Continue, fix batch cancellation to use the official cancel endpoint with a bounded Stop path while preserving finished paid results (including cancelled batches) for recovery, and keep dev log history when multiple Kilo processes run.
