// kilocode_change - new file
// Built-in skills that ship inside the CLI binary.
// Content is inlined at compile time via Bun's static import of .md files.
// Registered before all discovery phases so user skills with the same name override.

import KILO_CONFIG from "./kilo-config.md" with { type: "text" }
import TEAM_DELIVERY from "./team-delivery.md" with { type: "text" }

export interface BuiltinSkill {
  name: string
  description: string
  content: string
}

export const BUILTIN_SKILLS: BuiltinSkill[] = [
  {
    name: "kilo-config",
    description:
      "Guide for Kilo configuration: config paths, kilo.json fields, commands, agents, skills, permissions, MCPs, providers, TUI settings, plus Agent Manager worktree setup/run scripts, workflows, and state. Use for Kilo config questions, locating loaded config, changing settings, or Agent Manager questions about run/setup scripts, worktree setup/workflows, apply/merge/PR/conflicts, missing sessions/worktrees, and agent-manager.json recovery.",
    content: KILO_CONFIG,
  },
  {
    // team-delivery: user-authored skill (MIT, repo license), shipped verbatim.
    name: "team-delivery",
    description:
      'Run software work like a real product team (product owner, UX expert, developer, senior reviewer, first-time user, led by a CEO-minded coordinator) and finish only with verified results. Use for any task that creates or changes code, UI, configuration or architecture, including features, bug fixes, refactors, new apps and casual "just make it work" requests. Not needed for pure questions or explanations.',
    content: TEAM_DELIVERY,
  },
]
