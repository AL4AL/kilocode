import { Effect, Schema } from "effect"
import * as Tool from "@/tool/tool"
import { GoalPolicy } from "./policy"
import type { Goal } from "./runner"

const Parameters = Schema.Struct({
  status: Schema.Literals(["complete", "blocked"]),
  reason: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
})

const ControlParameters = Schema.Struct({
  action: Schema.Literals(["start", "resume"]).annotate({
    description: "start a new goal with an objective, or resume the saved goal.",
  }),
  objective: Schema.optional(
    Schema.String.annotate({ description: "The objective for action start. Ignored for action resume." }),
  ),
})

export const GoalTool = Tool.define(
  "goal",
  Effect.succeed({
    description:
      "Start or resume a session Goal so you keep working toward one objective across turns. Use action start with an objective, or action resume to continue a saved goal that is paused, blocked, or complete. The goal becomes active and the goal loop continues automatically after this turn. Do not keep working in this turn; give a short final response and report the outcome later with goal_report. Completion is your report, not independent verification. This tool does not grant permission or change scope.",
    parameters: ControlParameters,
    execute: (input: Schema.Schema.Type<typeof ControlParameters>, ctx: Tool.Context) =>
      Effect.gen(function* () {
        if (ctx.abort.aborted || !GoalPolicy.available(ctx.sessionID, "goal"))
          throw new Error("Goal control rejected: a goal is already active.")
        yield* ctx.ask({
          permission: "goal",
          patterns: [input.action],
          always: ["*"],
          metadata: { action: input.action, objective: input.objective },
        })
        const ops = ctx.extra?.["goalOps"] as Goal.Ops | undefined
        if (!ops) throw new Error("Goal control is unavailable in this runtime.")
        const result = yield* ops
          .arm({
            sessionID: ctx.sessionID,
            action: input.action,
            objective: input.objective,
          })
          .pipe(Effect.orDie)
        return {
          title: input.action === "start" ? "Goal started" : "Goal resumed",
          output: `Goal active: ${result.text}\nDo not continue this turn. Give a short final response; the goal loop continues automatically after this turn. Report completion or a blocker later with goal_report.`,
          metadata: { action: input.action, objective: result.text },
        }
      }),
  }),
)

export const GoalReportTool = Tool.define(
  "goal_report",
  Effect.succeed({
    description:
      "Report this active Goal as complete or blocked, with a concrete reason based on your work. This is your report, not independent verification. Only the Goal's root worker may report. A scheduled wait is not a blocker: when a wakeup, a cron task, or a background process can carry the goal forward, schedule it and the goal suspends until it fires instead of ending the goal. Report blocked only when no scheduled wait can help. Report after finishing work, then give your final response without further actions. The report is saved after the turn finishes; Stop, errors, or a replaced goal can invalidate it. This tool does not grant permission or change scope.",
    parameters: Parameters,
    execute: (input: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
      Effect.gen(function* () {
        const reason = input.reason.trim()
        if (!reason || ctx.abort.aborted || !GoalPolicy.available(ctx.sessionID, "goal_report"))
          throw new Error("Goal report rejected: no active root Goal execution.")
        yield* ctx.ask({
          permission: "goal_report",
          patterns: [input.status],
          always: ["*"],
          metadata: { status: input.status, reason },
        })
        if (
          !reason ||
          ctx.abort.aborted ||
          !GoalPolicy.report(ctx.sessionID, ctx.messageID, { status: input.status, reason })
        )
          throw new Error("Goal report rejected: no matching active root Goal execution.")
        return {
          title: `Goal reported ${input.status}`,
          output:
            "Report recorded for this turn. Give your final response now. The Goal state is saved only if this execution remains current and finishes without an error or rejected request.",
          metadata: { status: input.status, reason },
        }
      }),
  }),
)

const Ref = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.:-]{1,80}$/))
const Generation = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
const MissionParameters = Schema.Union([
  Schema.Struct({ action: Schema.Literal("status"), after: Schema.optional(Ref) }),
  Schema.Struct({ action: Schema.Literal("seal") }),
  Schema.Struct({ action: Schema.Literal("assert"), ref: Ref }),
  Schema.Struct({ action: Schema.Literal("inventory"), items: Schema.Array(Schema.Struct({ key: Ref, source: Ref })).check(Schema.isMaxLength(200)) }),
  Schema.Struct({ action: Schema.Literal("claim"), limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })) }),
  Schema.Struct({ action: Schema.Literal("settle"), items: Schema.Array(Schema.Struct({ key: Ref, generation: Generation, state: Schema.Literals(["done", "blocked", "reconcile"]) })).check(Schema.isMaxLength(200)) }),
  Schema.Struct({ action: Schema.Literal("reconcile"), key: Ref, generation: Generation, state: Schema.Literals(["pending", "done", "blocked"]), ref: Ref }),
  Schema.Struct({ action: Schema.Literal("note"), kind: Schema.Literals(["checkpoint", "blocker", "failed"]), ref: Ref }),
])

export const MissionProgressTool = Tool.define("mission_progress", Effect.succeed({
  description: "Manage an explicitly enabled Mission Goal. Import nonempty inventory before sealing it. Claim and settle bounded batches. Status lists unresolved keys and generations; pass the last key as after to see more. Inspect interrupted side effects before reconciling; never retry blindly. Use opaque IDs only, never secrets, customer data or output. Assertions and shell checkpoints are not trusted evidence. Verified completion is unsupported without a trusted delivery integration; report that blocker rather than claiming verified delivery.",
  parameters: MissionParameters,
  execute: (input: Schema.Schema.Type<typeof MissionParameters>, ctx: Tool.Context) => Effect.gen(function* () {
    if (ctx.abort.aborted || !GoalPolicy.mission(ctx.sessionID, ctx.messageID)) throw new Error("No active root Mission turn")
    yield* ctx.ask({ permission: "mission_progress", patterns: [input.action], always: ["*"], metadata: { action: input.action } })
    const mission = !ctx.abort.aborted && GoalPolicy.mission(ctx.sessionID, ctx.messageID)
    if (!mission) throw new Error("Mission turn is no longer current")
    const result = mission((db, id, worker) => {
      switch (input.action) {
        case "status": {
          const { objective, ...state } = db.summary(id, input.after)
          return state
        }
        case "seal": db.seal(id); return true
        case "inventory": return db.inventory(id, input.items)
        case "assert": db.note(id, "checkpoint", `assert:${input.ref}`); return "Recorded as an unverified assertion"
        case "claim": return db.claim(id, worker, input.limit, 300_000).map(({ mission, worker, ...item }) => item)
        case "settle": return db.settle(id, input.items.map((item) => ({ ...item, mission: id, worker })))
        case "reconcile": return db.reconcile(id, input.key, input.generation, input.state, input.ref)
        case "note": db.note(id, input.kind, input.ref); return true
      }
    })
    return { title: `Mission: ${input.action}`, output: JSON.stringify(result), metadata: { action: input.action } }
  }),
}))
