import path from "path"
import { Effect, Schema } from "effect"
import { InstanceState } from "@/effect/instance-state"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { assertExternalDirectoryEffect } from "./external-directory"
import DESCRIPTION from "./glob.txt"
import * as Tool from "./tool"
// kilocode_change start - search ignored paths the user listed in config
import { Config } from "@/config/config"
import * as KiloGlob from "@/kilocode/tool/glob-ignored"
import { spanRoots } from "@/project/instance-context" // kilocode_change
// kilocode_change end

// kilocode_change start — support absolute glob patterns (e.g. ~/.config/kilo/command/*.md)
function normalize(p: string) {
  return p.replaceAll("\\", "/")
}

function split(pattern: string) {
  const normalized = normalize(pattern)
  if (!path.isAbsolute(normalized)) return
  const index = normalized.search(/[*?{[]/)
  if (index === -1) return { dir: normalized, pattern: "*" }
  const slice = normalized.slice(0, index)
  const cut = slice.lastIndexOf("/")
  const dir = cut > 0 ? slice.slice(0, cut) : "/"
  const next = normalized.slice(cut + 1)
  return { dir, pattern: next || "*" }
}
// kilocode_change end

export const Parameters = Schema.Struct({
  pattern: Schema.String.annotate({ description: "The glob pattern to match files against" }),
  path: Schema.optional(Schema.String).annotate({
    description: `The directory to search in. If not specified, all workspace folders will be searched (or the current working directory when there is only one). IMPORTANT: Omit this field to use the default search. DO NOT enter "undefined" or "null" - simply omit it for the default behavior. Must be a valid directory path if provided.`, // kilocode_change
  }),
})

export const GlobTool = Tool.define(
  "glob",
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const ripgrep = yield* Ripgrep.Service
    const config = yield* Config.Service // kilocode_change
    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: { pattern: string; path?: string }, ctx: Tool.Context) =>
        Effect.gen(function* () {
          const ins = yield* InstanceState.context
          const absolute = split(params.pattern) // kilocode_change
          yield* ctx.ask({
            permission: "glob",
            patterns: [params.pattern],
            always: ["*"],
            metadata: {
              pattern: params.pattern,
              path: params.path,
            },
          })

          // kilocode_change start
          const base = absolute?.dir ?? params.path ?? ins.directory
          const search = path.isAbsolute(base) ? base : path.resolve(ins.directory, base)
          yield* assertExternalDirectoryEffect(ctx, search, {
            bypass: false,
            kind: "directory",
          })

          const limit = 100
          // Default searches fan out across every workspace folder with one shared limit, searched sequentially so later folders only get the budget earlier ones left; an explicit path or absolute pattern keeps the single-directory search above.
          const span = !absolute && !params.path ? spanRoots(ins) : []
          const searches = span.length > 1 ? span : [search]
          const files: string[] = []
          const seen = new Set<string>()
          const state = { cut: false, partial: false }
          for (const dir of searches) {
            const budget = limit - files.length
            if (budget <= 0) {
              state.cut = true
              break
            }
            const info = yield* fs.stat(dir).pipe(Effect.catch(() => Effect.succeed(undefined)))
            if (info?.type === "File") {
              if (searches.length === 1) throw new Error(`glob path must be a directory: ${dir}`)
              continue
            }
            const result = yield* KiloGlob.search(ripgrep, config, searches.length > 1 ? dir : ins.directory, {
              cwd: dir,
              pattern: absolute?.pattern ?? params.pattern,
              limit: budget,
              signal: ctx.abort,
            })
            for (const item of result.items) {
              const full = path.resolve(dir, item.path)
              if (seen.has(full)) continue
              seen.add(full)
              files.push(full)
            }
            state.partial ||= result.partial
            if (result.truncated) {
              state.cut = true
              break
            }
          }
          const truncated = state.cut
          // kilocode_change end

          const output = []
          if (files.length === 0) output.push("No files found")
          if (files.length > 0) {
            output.push(...files)
            if (truncated) {
              output.push("")
              output.push(
                `(Results are truncated: showing first ${limit} results. Consider using a more specific path or pattern.)`,
              )
            }
            if (state.partial) output.push("", "(Some discovered files could not be read.)") // kilocode_change
          }

          return {
            title: path.relative(ins.worktree, searches.at(0) ?? search), // kilocode_change - fan-out titles from the first searched folder
            metadata: {
              count: files.length,
              truncated,
            },
            output: output.join("\n"),
          }
        }).pipe(Effect.orDie),
    }
  }),
)
