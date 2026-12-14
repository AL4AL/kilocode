import path from "path"
import { Effect, Schema } from "effect"
import { InstanceState } from "@/effect/instance-state"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import * as KiloGrep from "@/kilocode/tool/grep-signal-controls" // kilocode_change
import { spanRoots } from "@/project/instance-context" // kilocode_change
import { assertExternalDirectoryEffect } from "./external-directory"
import DESCRIPTION from "./grep.txt"
import * as Tool from "./tool"

export const Parameters = Schema.Struct({
  pattern: Schema.String.annotate({ description: "Pattern to search for in file contents (regex by default)" }), // kilocode_change
  path: Schema.optional(Schema.String).annotate({
    description:
      "The directory to search in. Defaults to searching all workspace folders (the current working directory when there is only one).", // kilocode_change
  }),
  include: Schema.optional(Schema.String).annotate({
    description: 'File pattern to include in the search (e.g. "*.js", "*.{ts,tsx}")',
  }),
  ...KiloGrep.fields, // kilocode_change
})

export const GrepTool = Tool.define(
  "grep",
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const ripgrep = yield* Ripgrep.Service
    return {
      description: KiloGrep.describe(DESCRIPTION), // kilocode_change
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        Effect.gen(function* () {
          const limit = params.limit ?? KiloGrep.DEFAULT_LIMIT // kilocode_change
          const context = params.context ?? 0 // kilocode_change
          const empty = {
            title: params.pattern,
            metadata: { matches: 0, truncated: false },
            output: "No files found",
          }
          if (!params.pattern) {
            throw new Error("pattern is required")
          }

          yield* ctx.ask({
            permission: "grep",
            patterns: [params.pattern],
            always: ["*"],
            metadata: {
              pattern: params.pattern,
              path: params.path,
              include: params.include,
              ...KiloGrep.metadata(params, limit, context), // kilocode_change
            },
          })

          const ins = yield* InstanceState.context
          const requested = path.isAbsolute(params.path ?? ins.directory)
            ? (params.path ?? ins.directory)
            : path.join(ins.directory, params.path ?? ".")
          const requestedInfo = yield* fs.stat(requested).pipe(Effect.catch(() => Effect.succeed(undefined)))
          yield* assertExternalDirectoryEffect(ctx, requested, {
            bypass: false,
            kind: requestedInfo?.type === "Directory" ? "directory" : "file",
          })

          // kilocode_change start - default searches fan out across every workspace folder under one shared match limit, searched sequentially with the remaining budget; an explicit path keeps the single-target search below. Rows resolve against the unresolved target so symlinked aliases stay as the caller spelled them.
          const span = !params.path ? spanRoots(ins) : []
          const targets = span.length > 1 ? span : [requested]
          const rows: { path: string; line: number; text: string; context: boolean; textTruncated: boolean }[] = []
          const state = { cut: false, partial: false, matches: 0 }
          for (const target of targets) {
            if (state.matches >= limit) {
              state.cut = true
              break
            }
            const search = FSUtil.resolve(target)
            const info = yield* fs.stat(search).pipe(Effect.catch(() => Effect.succeed(undefined)))
            if (!info || (info.type !== "File" && info.type !== "Directory")) continue
            const cwd = info.type === "Directory" ? search : path.dirname(search)
            const base = info.type === "Directory" ? target : path.dirname(target)
            const result = yield* ripgrep.grep({
              cwd,
              file: info.type === "File" ? path.basename(search) : undefined,
              pattern: params.pattern,
              include: params.include,
              ...KiloGrep.options(params, limit - state.matches, context),
              signal: ctx.abort,
            })
            for (const item of result.items) {
              rows.push({
                path: path.resolve(base, item.entry.path),
                line: item.line,
                text: item.text,
                context: item.context,
                textTruncated: item.textTruncated,
              })
            }
            state.matches += result.items.filter((item) => !item.context).length
            state.partial ||= result.partial
            if (result.truncated) {
              state.cut = true
              break
            }
          }
          if (rows.length === 0) return empty
          // kilocode_change end

          const truncated = state.cut // kilocode_change
          const final = rows
          if (final.length === 0) return empty

          const total = rows.filter((row) => !row.context).length // kilocode_change
          const hasMore = truncated // kilocode_change
          const output = [`Found ${total} matches${hasMore ? " (more matches available)" : ""}`]

          let current = ""
          for (const match of final) {
            if (current !== match.path) {
              if (current !== "") output.push("")
              current = match.path
              output.push(`${match.path}:`)
            }
            output.push(KiloGrep.line(match, context)) // kilocode_change
          }

          if (truncated) {
            output.push("")
            output.push(KiloGrep.limitNotice(limit)) // kilocode_change
          }
          output.push(...KiloGrep.notices(rows)) // kilocode_change
          if (state.partial) output.push("", "(Some paths were inaccessible.)") // kilocode_change

          return {
            title: params.pattern,
            metadata: {
              matches: total,
              truncated,
            },
            output: output.join("\n"),
          }
        }).pipe(Effect.orDie),
    }
  }),
)
