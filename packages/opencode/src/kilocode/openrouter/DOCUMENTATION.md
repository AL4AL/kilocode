# OpenRouter Batch API (implementation notes)

Docs read (2026-11-14):

| Topic | URL |
|---|---|
| Quickstart | https://openrouter.ai/docs/batch-quickstart |
| Create | https://openrouter.ai/docs/api/api-reference/batch/create-a-batch |
| Get | https://openrouter.ai/docs/api/api-reference/batch/get-a-batch |
| Cancel | https://openrouter.ai/docs/api/api-reference/batch/cancel-a-batch |
| List | https://openrouter.ai/docs/api/api-reference/batch/list-batches |
| Reasoning tokens | https://openrouter.ai/docs/use-cases/reasoning-tokens |
| Anthropic batch | https://platform.claude.com/docs/en/build-with-claude/batch-processing |

## Behavior we implement

- `POST https://openrouter.ai/api/v1/batches` → **202**, `status: "validating"`.
- Poll `GET /v1/batches/{id}` every **5s** while `kilo serve` runs (default `KILO_OPENROUTER_BATCH_POLL_MS=5000`); backoff to 60s on `429`. No client timeout. Treat HTTP `404` during normal poll as “not visible yet”; cancel verification's `waitUntilGone` treats `404` as gone. For `completed`, wait until `results` is non-null (per quickstart). Thrown fetch/network errors are transient like `5xx` and retry at the poll interval; `402`/`410` fail immediately as a typed `BatchHttpError`. On abort, transient poll/read/network/5xx/429 errors, or interruption while yielding events, the pending store row is kept so the next processor attempt resumes the same `batchId` (no duplicate POST). Terminal batches with usable result items succeed regardless of terminal status (including `cancelled` with billed finished rows); terminal batches without results or with an unusable result clear the row/status and throw so a later retry/Continue starts a fresh batch. Fatal `402`/`410` clear and fail immediately.
- `POST /v1/batches/{id}/cancel` on user cancel. `200` returns the batch in its current status; if non-terminal, poll until terminal or `404`. The whole `cancelTurn` call shares one deadline budget (`KILO_OPENROUTER_BATCH_CANCEL_TIMEOUT_MS`, default 30s), including auth lookup, status updates, and all rows, while the session shows `waiting_batch` with `phase: "cancelling"`. `404` means gone and clears the row. `403` (org cancellation disabled), `409` (already ended/not cancelable), or transient `429`/`5xx`/network failure never clears the row blindly: inspect with `GET`, preserve results, and mark the row `detached` for quiet background recovery. A terminal batch with usable result items is kept detached for the resume sweep to backfill; terminal batches with no results are cleared. Already-detached rows are skipped by Stop; any rows unfinished when the shared deadline hits are detached with active released and waiting status cleared. The local poll is aborted promptly, so Stop cannot hang.
- Request JSON: `endpoint`, `model`, optional `provider` / `completion_window` / `callback_url` **before** `requests`.
- One chat step → one batch with a single `requests[]` item (`custom_id` per user message). While that row is in `openrouter-batch.json`, a second `LLM.run` for the same user message **resumes poll** on the stored `batchId` instead of POSTing again (session retries / reconnect during `waiting_batch`).
- BYOK OpenRouter API key only (not Kilo Gateway batch).
- Resume: persisted `batchId` in `openrouter-batch.json`; `armBatchResumeLoop()` sweeps every **5s** while `kilo serve` runs (extension enabled). `OpenRouterBatchPostCompletion` applies backfill, then dispatches local tool calls (same semantics as live `withToolDispatch`) when pending tool parts exist. Resume does not run while `OpenRouterBatchActive` holds the session or the assistant message already has text/reasoning parts (avoids duplicating live batch output). Rows marked `detached` are GET-only in the sweep (no `waiting_batch` status and no long poll): terminal rows with usable results go through `finishCompleted` backfill, terminal rows without or with unusable results are cleared, and non-terminal rows stay quiet. Non-detached rows keep the existing long-poll start behavior; waiting status is cleared only when it still matches the row’s `customId`. Backfill records **OpenRouter `usage.cost` only** (no models.dev catalog fallback), is idempotent after the assistant turn is finished, and can correct an inflated stored cost on a later sweep. Optional auto-continue: set `KILO_OPENROUTER_BATCH_AUTO_CONTINUE=1` to fork `prompt.loop` after tools settle when the session is idle and unblocked. No webhooks, no GCS/BQ `input`.
- Logs: `dev.log` is append-only across `Log.init` calls and processes/windows sharing the data dir; a second `kilo serve` with a different `KILO_RUN_ID` no longer truncates the first process's batch diagnostics. Timestamped non-dev log files keep their per-init behavior.

## Polling and failures

Aligned with the quickstart `waitForBatch` pattern:

| Situation | Behavior |
|---|---|
| `validating` / `in_progress` / `finalizing` / `cancelling` | Keep polling at `KILO_OPENROUTER_BATCH_POLL_MS` (default 5s). |
| `completed` but `results` is null | Keep polling until results arrive (GET can lag webhooks). |
| HTTP `404` on GET | Treat as eventual consistency; keep polling (do not surface “batch not found” immediately). |
| HTTP `429` | Sleep at least 60s, then retry. |
| HTTP `5xx` | Sleep 5s, retry. |
| Thrown fetch/network error | Treat as transient: sleep poll interval, then retry; abort stops promptly. |
| HTTP `402` or `410` | Fail immediately with `BatchHttpError` (billing / gone) and clear the pending row. |
| `failed` / `expired` / `cancelled` without result items | Fail the turn with OpenRouter `error.message` and clear the pending row. |
| Any terminal status with usable result items | Treat as success (including `cancelled` with billed finished rows); emit/apply results and clear the pending row. |
| Terminal batch with unusable result (missing item, item error, status >= 400, no choices, empty results) | Clear pending row/status and surface the error so a later retry/Continue starts a fresh batch. |
| Abort, transient poll/read/network/5xx/429 error, or interruption during event yield | Keep the pending row so the next attempt resumes the same batch; never duplicate POST. |

There is no Kilo-side poll timeout. A turn stays in `waiting_batch` until OpenRouter returns a terminal status or the user stops.

## Reasoning replay

OpenRouter batch takes the same request body as the sync chat endpoint, so reasoning is replayed as a message field, never as a `content` part.

- **Preserve (default).** An assistant turn with a stored `reasoning` part sends plaintext `reasoning`. When the live provider kept structured `openrouter.reasoning_details` (Anthropic thinking signatures, Gemini thought signatures), those blocks are sent verbatim as `reasoning_details` in their original order. Batch completion copies `message.reasoning_details` into the `step-finish` metadata so [`reasoning-replay.ts`](../session/reasoning-replay.ts) attaches it to the stored reasoning/tool parts.
- **Strip fallback.** After a provider rejects reasoning (`unsupported 'reasoning' content`), the turn is marked and the next POST omits reasoning entirely. The mark clears after a successful batch, so a transient rejection does not permanently disable reasoning.

Docs: OpenRouter [reasoning tokens](https://openrouter.ai/docs/use-cases/reasoning-tokens) (replay with `reasoning` or `reasoning_details`; preserve blocks for tool calling; the sequence must match) and [batch quickstart](https://openrouter.ai/docs/batch-quickstart) (batch uses the same body as sync; `/v1/messages` batch keeps thinking signatures). Anthropic [batch processing](https://platform.claude.com/docs/en/build-with-claude/batch-processing) supports extended thinking.

Batch stays on `/v1/chat/completions`. Switching Anthropic models to `/v1/messages` would preserve signed thinking blocks more directly, but needs a separate request/response path.

## Refusals vs content filters

- A batch item with `finish_reason: "content_filter"` is a **refusal**, not moderation, when OpenRouter reports `message.refusal` or the upstream provider/model is Anthropic/Claude. Those finish as `refusal`, and when there is no content body the refusal text is emitted as assistant text so the turn is not silent.
- A refusal is authoritative even when `finish_reason` is `stop`, because OpenRouter only normalizes Anthropic's `stop_reason: "refusal"` on some paths. Other `content_filter` finishes stay `content-filter`.
- The turn error reads "The model declined this request (safety refusal)…". The error name stays `ContentFilterError` for ACP compatibility; ACP maps that name to `stopReason: refusal`.
- The interactive AI SDK chat path still reports OpenRouter's normalized `content_filter` finish. The batch path and the native `@opencode-ai/llm` protocols (Anthropic `stop_reason`, chat `finish_reason`) distinguish refusals today.

## Prompt caching

`normalizeBatchMessages` removes AI SDK-only `providerOptions` / `providerMetadata` from content parts. That includes the `cacheControl` hint `ProviderTransform` adds for OpenRouter, so batch requests do not forward prompt-cache breakpoints today. Cached-token usage is still reported; add a provider `cache_control` mapping here if batch caching becomes a target.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `KILO_OPENROUTER_BATCH_POLL_MS` | `5000` | Interval between `GET /v1/batches/{id}` while pending. |
| `KILO_OPENROUTER_BATCH_CANCEL_TIMEOUT_MS` | `30000` | Shared deadline for the whole cancel operation (auth/status/cancel/verification across rows); unfinished rows detach for recovery. |
| `KILO_OPENROUTER_BATCH_AUTO_CONTINUE` | off | When `1`, post-completion forks `prompt.loop` after batch backfill + tool dispatch if the turn still needs a model step and the session is idle. |

## Post-completion (serve restart / sweep)

When a batch finishes while no live LLM stream is attached (e.g. `kilo serve` restarted during `waiting_batch`), [`batch-post-completion.ts`](./batch-post-completion.ts) runs:

1. **Backfill** — persist assistant text, usage, `finish`, and pending tool parts ([`batch-backfill.ts`](./batch-backfill.ts)).
2. **Tool dispatch** — execute pending tool calls on the same assistant ([`batch-tool-replay.ts`](./batch-tool-replay.ts); mirrors live [`batch-tool-dispatch.ts`](./batch-tool-dispatch.ts)).
3. **Auto-continue** (optional) — if `KILO_OPENROUTER_BATCH_AUTO_CONTINUE=1` and the session is idle, fork another model step ([`batch-continue.ts`](./batch-continue.ts)).

Logs use the `openrouter.batch.post-completion` service name. If tools stay `pending`, check serve logs for replay errors; you can still use **Continue turn** in the extension or send a new user message.

Detached rows left by cancel verification (`detached: true`) are recovered by the same sweep without setting `waiting_batch`: each tick GETs the batch once, backfills via `finishCompleted` when a terminal batch has usable results (including `cancelled` with result items), clears terminal batches without results or with unusable results, and leaves non-terminal batches quiet. Manual Continue/Resume keeps pending/aborted/detached rows so the next run resumes the stored `batchId` instead of POSTing a duplicate.

## Batch-eligible models

OpenRouter **chat** models are loaded live from `GET /api/v1/models` (`output_modalities=text`, `endpoints=/api/v1/chat/completions`) when `OPENROUTER_API_KEY` is set — see [`catalog.ts`](./catalog.ts).

The live catalog must not filter the models API to chat-only endpoints (that drops `provider/model:batch` rows). `fromList` ingests those twins and sets `batch` on the chat base model; synthetic `*-batch` ids are still added in [`batch-models.ts`](./batch-models.ts) when no `:batch` twin exists.

`ModelCache` paginates through OpenRouter `links.next` until the list is exhausted, compares row count to `total_count`, and logs a warning when incomplete. With an API key, the VS Code extension loads this list from `kilo serve` (`GET /provider`); live rows overlay the bundled models.dev baseline so config-only entries are not dropped.
