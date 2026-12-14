import { LocalContext } from "@/util/local-context"
import { FSUtil } from "@opencode-ai/core/fs-util"
import path from "path" // kilocode_change
import type * as Project from "./project"

export interface InstanceContext {
  directory: string
  worktree: string
  project: Project.Info
  // kilocode_change - peer workspace folders the client opened in this window; `directory` stays the primary and alone sources config/project
  roots?: string[] // kilocode_change
}

export const context = LocalContext.create<InstanceContext>("instance")

/**
 * Check if a path is within the project boundary.
 * Returns true if path is inside ctx.directory OR ctx.worktree.
 * Paths within the worktree but outside the working directory should not trigger external_directory permission.
 */
export function containsPath(filepath: string, ctx: InstanceContext): boolean {
  if (FSUtil.contains(ctx.directory, filepath)) return true
  // kilocode_change start - a "/" span root would match every absolute path, so it grants nothing
  const span = ctx.roots?.some((dir) => dir !== "/" && FSUtil.contains(dir, filepath)) ?? false
  if (span) return true
  // kilocode_change end
  // Non-git projects set worktree to "/" which would match ANY absolute path.
  // Skip worktree check in this case to preserve external_directory permissions.
  if (ctx.worktree === "/") return false
  return FSUtil.contains(ctx.worktree, filepath)
}

// kilocode_change start - the one gate every consumer that advertises or fans out across peer folders shares: the window's span roots, de-duplicated and without the filesystem root, but only when the instance primary is itself one of those folders. A primary outside the window folders (e.g. an Agent Manager worktree) must never inherit a window it does not belong to, so such instances see no span at all. Permissions stay wider than this gate (containsPath above honours raw roots); this gate decides what the agent is told and searches by default.
export function spanRoots(ctx: InstanceContext): string[] {
  if (!ctx.roots) return []
  const roots = [...new Set(ctx.roots.map((dir) => path.resolve(dir)).filter((dir) => path.parse(dir).root !== dir))]
  const primary = path.resolve(ctx.directory)
  if (!roots.some((dir) => FSUtil.contains(dir, primary) && FSUtil.contains(primary, dir))) return []
  // Nested roots (a folder inside another open folder) would double-search and double-count the inner subtree; the outermost root already covers it.
  return roots.filter((dir) => !roots.some((outer) => outer !== dir && FSUtil.contains(outer, dir)))
}
// kilocode_change end
