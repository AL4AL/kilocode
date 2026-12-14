import { Effect } from "effect"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, SessionID } from "@/session/schema"
import { KiloSession } from "@/kilocode/session"

type Slot = {
  readonly seq: number
  readonly version: number
  readonly target: MessageID
  urgent: boolean
  started: boolean
  readonly gate: PromiseWithResolvers<void>
}

type Target = {
  readonly base: MessageID
  readonly extras: ReadonlySet<MessageID>
}

export namespace KiloSessionPromptQueue {
  const versions = new Map<SessionID, number>()
  const targets = new Map<SessionID, Target>()
  // Message IDs whose queued slot was cancelled via drop().
  const dropped = new Map<SessionID, Set<MessageID>>()
  // Monotonic arrival counter per session. latest holds the seq of the most
  // recently enqueued slot; activeSince snapshots latest at the moment the
  // currently running slot actually started. hasFollowup returns true only when
  // a newer slot was enqueued after the active one began running.
  const latest = new Map<SessionID, number>()
  const activeSince = new Map<SessionID, number>()
  // FIFO waiting list of user message IDs that have been
  // enqueued but have not yet started running, in execution order. The
  // currently-running slot's own message is never in this list. Published via
  // session.queue.changed so remote clients can reconcile "Queued" badges.
  // Steer promotes a waiting ID to the head without touching the others.
  const waiting = new Map<SessionID, MessageID[]>()
  // All live slots per session, keyed by target. A slot parks on its gate
  // until the scheduler picks it (head of waiting, or immediately when idle),
  // so execution order always follows the waiting list rather than the order
  // in which prompt fibers happened to start.
  const slots = new Map<SessionID, Map<MessageID, Slot>>()
  // Target of the slot that currently owns the turn (reserved at enqueue,
  // running once its work starts). At most one per session.
  const live = new Map<SessionID, MessageID>()
  // Only newer foreground prompts may dismiss questions; background results
  // still hand off at the next step boundary.
  const interactive = new Map<MessageID, number>()
  // Message IDs whose turn handed off to a queued follow-up. The goal runner
  // reads this to keep an active goal running after a user prompt preempts its
  // continuation turn instead of settling the goal to paused.
  const superseded = new Map<SessionID, Set<MessageID>>()
  let seq = 0

  /** @internal - test-only helper */
  export function _hasInternalState(sessionID: SessionID): boolean {
    return (
      versions.has(sessionID) ||
      targets.has(sessionID) ||
      dropped.has(sessionID) ||
      latest.has(sessionID) ||
      activeSince.has(sessionID) ||
      waiting.has(sessionID) ||
      superseded.has(sessionID) ||
      slots.has(sessionID) ||
      live.has(sessionID)
    )
  }

  const version = (sessionID: SessionID) => versions.get(sessionID) ?? 0
  // Skip a slot when the whole session queue was cancelled after it was enqueued
  // or when that specific queued message was dropped.
  const isCancelled = (sessionID: SessionID, slot: Slot) =>
    slot.version !== version(sessionID) || dropped.get(sessionID)?.has(slot.target)

  // Read-only FIFO snapshot of the per-session waiting
  // list. Used by replay-on-subscribe in remote-sender.ts to always emit the
  // current queue state (including empty) to a resubscribing client.
  export function snapshot(sessionID: SessionID): MessageID[] {
    return [...(waiting.get(sessionID) ?? [])]
  }

  // Emit session.queue.changed when the waiting set
  // actually changes; suppress the redundant empty→empty transition to keep
  // the bus quiet. Replay uses snapshot() directly so it is never affected.
  const publishIfChanged = (sessionID: SessionID, next: MessageID[]) => {
    const prev = waiting.get(sessionID) ?? []
    if (prev.length === 0 && next.length === 0) return
    if (prev.length === next.length && prev.every((id, i) => id === next[i])) return
    if (next.length === 0) waiting.delete(sessionID)
    else waiting.set(sessionID, next)
    KiloSession.publishQueueChangedAsync({ sessionID, queued: snapshot(sessionID) })
  }

  const unwait = (sessionID: SessionID, id: MessageID) => {
    const list = waiting.get(sessionID)
    if (!list) return
    const index = list.indexOf(id)
    if (index < 0) return
    publishIfChanged(sessionID, [...list.slice(0, index), ...list.slice(index + 1)])
  }

  // Hand the turn to the head of the waiting list. Cancelled heads are woken
  // so their fibers can settle as cancelled instead of parking forever.
  const pick = (sessionID: SessionID) => {
    const list = waiting.get(sessionID) ?? []
    for (let i = 0; i < list.length; i++) {
      const id = list[i]!
      const slot = slots.get(sessionID)?.get(id)
      if (!slot || isCancelled(sessionID, slot)) {
        slot?.gate.resolve()
        continue
      }
      live.set(sessionID, id)
      publishIfChanged(sessionID, list.slice(i + 1))
      slot.gate.resolve()
      return
    }
    publishIfChanged(sessionID, [])
  }

  const clean = (sessionID: SessionID) => {
    versions.delete(sessionID)
    targets.delete(sessionID)
    dropped.delete(sessionID)
    latest.delete(sessionID)
    activeSince.delete(sessionID)
    superseded.delete(sessionID)
    waiting.delete(sessionID)
  }

  export function cancel(sessionID: SessionID) {
    return Effect.sync(() => {
      if (!slots.has(sessionID) && !live.has(sessionID)) {
        clean(sessionID)
        // Cancel on an idle session still drops any
        // lingering waiting entry, then publishes an empty snapshot.
        publishIfChanged(sessionID, [])
        return
      }
      // Active turn: bump version invalidates the
      // queued slots, then drop the waiting list and publish empty. Wake the
      // parked slots so they observe the version bump and settle cancelled;
      // the active slot is stopped by the caller interrupting its runner.
      publishIfChanged(sessionID, [])
      versions.set(sessionID, version(sessionID) + 1)
      dropped.delete(sessionID)
      superseded.delete(sessionID)
      const current = live.get(sessionID)
      for (const slot of slots.get(sessionID)?.values() ?? []) {
        if (slot.target !== current) slot.gate.resolve()
      }
    })
  }

  export function drop(sessionID: SessionID, messageID: MessageID) {
    return Effect.sync(() => {
      const list = waiting.get(sessionID) ?? []
      const index = list.indexOf(messageID)
      if (index === -1) return false
      publishIfChanged(sessionID, [...list.slice(0, index), ...list.slice(index + 1)])
      const cancelled = dropped.get(sessionID) ?? new Set<MessageID>()
      cancelled.add(messageID)
      dropped.set(sessionID, cancelled)
      // Wake the parked slot so its fiber settles as cancelled promptly
      // instead of waiting for the active turn to finish.
      slots.get(sessionID)?.get(messageID)?.gate.resolve()
      return true
    })
  }

  /**
   * Promote a waiting prompt to the head of the queue and flag it urgent, so
   * the active turn hands off at the next step boundary even when the caller
   * cannot interrupt mid-stream. Other waiting prompts keep their relative
   * order behind it. Returns false when the message is not waiting (already
   * running, dropped, or unknown) so callers can treat steer as idempotent.
   */
  export function steer(sessionID: SessionID, messageID: MessageID): boolean {
    const list = waiting.get(sessionID) ?? []
    const index = list.indexOf(messageID)
    if (index < 0) return false
    const slot = slots.get(sessionID)?.get(messageID)
    if (slot) slot.urgent = true
    if (index > 0) publishIfChanged(sessionID, [messageID, ...list.slice(0, index), ...list.slice(index + 1)])
    return true
  }

  // Record that the turn owning `target` handed off to a queued follow-up, so a
  // caller that owns the turn (the goal runner) can resume instead of treating
  // the handoff as a stop. Keyed by the turn's own message ID, so a later turn
  // cannot overwrite it.
  export function markSuperseded(sessionID: SessionID, target: MessageID) {
    const set = superseded.get(sessionID) ?? new Set<MessageID>()
    set.add(target)
    superseded.set(sessionID, set)
  }

  // Read and clear the superseded markers for the session. Returns whether
  // `target` was among them. Clearing the whole set bounds stale markers left
  // by handoffs no owner consumed.
  export function consumeSuperseded(sessionID: SessionID, target: MessageID) {
    const set = superseded.get(sessionID)
    if (!set) return false
    superseded.delete(sessionID)
    return set.has(target)
  }

  /**
   * Exempt an injected user message from being hidden by scope().
   * Called after internal follow-ups or compaction markers are persisted so
   * they are visible without also unhiding unrelated prompts queued mid-turn.
   */
  export function retarget(sessionID: SessionID, id: MessageID) {
    const current = targets.get(sessionID)
    if (!current) return
    const extras = new Set(current.extras)
    extras.add(id)
    targets.set(sessionID, { base: current.base, extras })
  }

  export function active(sessionID: SessionID) {
    return targets.get(sessionID)?.base
  }

  export function owner(sessionID: SessionID, messageID: MessageID) {
    const target = targets.get(sessionID)
    return target?.base === messageID || target?.extras.has(messageID) ? target.base : undefined
  }

  /**
   * True when a newer prompt was enqueued after the currently running slot
   * began. The question/suggestion guards call this to auto-dismiss blockers
   * a follow-up would otherwise sit behind — a queued prompt must not leave a
   * dangling blocker for the turn that follows it.
   * The question guard passes foreground=true so notifications cannot dismiss
   * questions, including when older foreground prompts are still queued.
   */
  export function hasFollowup(sessionID: SessionID, foreground = false): boolean {
    const l = latest.get(sessionID) ?? 0
    const a = activeSince.get(sessionID) ?? 0
    return l > a && (waiting.get(sessionID)?.some((id) => !foreground || (interactive.get(id) ?? 0) > a) ?? false)
  }

  /**
   * True when a waiting slot asked to take over at the next step boundary:
   * an explicitly steered prompt, a human steering a subagent, or a synthetic
   * background result. Ordinary queued user prompts are not urgent — they
   * wait for the active turn to complete in full.
   */
  export function hasUrgent(sessionID: SessionID): boolean {
    const since = activeSince.get(sessionID) ?? 0
    return (
      waiting.get(sessionID)?.some((id) => {
        const slot = slots.get(sessionID)?.get(id)
        return !!slot?.urgent && slot.seq > since
      }) ?? false
    )
  }

  export function scope(sessionID: SessionID, messages: MessageV2.WithParts[]) {
    const target = targets.get(sessionID)
    if (!target) return messages

    const hidden = new Set(
      messages
        .filter((item) => item.info.role === "user" && item.info.id > target.base && !target.extras.has(item.info.id))
        .map((item) => item.info.id),
    )
    const visible = messages.filter((item) => {
      if (item.info.role === "user") return !hidden.has(item.info.id)
      if (item.info.role === "assistant") return !hidden.has(item.info.parentID)
      return true
    })

    // When a user prompt is queued mid-turn, its time_created falls in the
    // middle of the prior turn's messages (a later assistant step in that turn
    // was written after the queue event). Ordering by time_created alone puts
    // the queued prompt before the prior turn's final assistant reply, which
    // makes the next request end with an assistant message and trips Anthropic's
    // prefill rejection. Move the target user message (and any injected
    // follow-ups) plus their own turn's assistant messages to the end so the
    // request always ends with the queued user prompt (or its latest assistant
    // step).
    const ownsID = (id: MessageID) => id === target.base || target.extras.has(id)
    const owns = (item: MessageV2.WithParts) => {
      if (item.info.role === "user") return ownsID(item.info.id)
      if (item.info.role === "assistant") return ownsID(item.info.parentID)
      return false
    }
    const before: MessageV2.WithParts[] = []
    const after: MessageV2.WithParts[] = []
    for (const item of visible) (owns(item) ? after : before).push(item)
    if (after.length === 0) return visible
    return [...before, ...after]
  }

  export function enqueue<A, E>(
    sessionID: SessionID,
    target: MessageID,
    work: Effect.Effect<A, E>,
    cancelled: Effect.Effect<A, E>,
    reserved: Effect.Effect<void> = Effect.void,
    foreground = true,
    urgent = false,
  ): Effect.Effect<A, E> {
    return Effect.acquireUseRelease(
      Effect.sync(() => {
        const mine = ++seq
        latest.set(sessionID, mine)
        if (foreground) interactive.set(target, mine)
        const slot: Slot = {
          seq: mine,
          version: version(sessionID),
          target,
          urgent,
          started: false,
          gate: Promise.withResolvers<void>(),
        }
        const map = slots.get(sessionID) ?? new Map<MessageID, Slot>()
        map.set(target, slot)
        slots.set(sessionID, map)
        // Reserve the turn synchronously when idle so a second enqueue in the
        // same tick joins the waiting list instead of also starting.
        if (!live.has(sessionID)) {
          live.set(sessionID, target)
          slot.gate.resolve()
        } else {
          const list = waiting.get(sessionID) ?? []
          publishIfChanged(sessionID, [...list, target])
        }
        return slot
      }),
      (slot) =>
        reserved.pipe(
          Effect.andThen(Effect.promise(() => slot.gate.promise)),
          Effect.flatMap(() => {
            if (isCancelled(sessionID, slot)) return cancelled
            slot.started = true
            // Snapshot the latest seq at the moment this slot actually starts
            // running. hasFollowup compares against this value so the slot only
            // breaks when something newer than itself arrives.
            activeSince.set(sessionID, latest.get(sessionID) ?? slot.seq)
            return Effect.acquireUseRelease(
              Effect.sync(() => {
                targets.set(sessionID, { base: target, extras: new Set() })
              }),
              () => work,
              () =>
                Effect.sync(() => {
                  if (targets.get(sessionID)?.base === target) targets.delete(sessionID)
                }),
            )
          }),
        ),
      (slot) =>
        Effect.sync(() => {
          interactive.delete(target)
          const map = slots.get(sessionID)
          map?.delete(target)
          if (map?.size === 0) slots.delete(sessionID)
          // A slot that never started (cancelled while waiting, failed
          // reserved) must not linger as a phantom queued entry.
          if (!slot.started) unwait(sessionID, target)
          if (live.get(sessionID) === target) {
            live.delete(sessionID)
            pick(sessionID)
          }
          if (!slots.has(sessionID) && !live.has(sessionID)) clean(sessionID)
        }),
    )
  }
}
