// kilocode_change - new file
/** Branding for the AL4AL distribution (Monster Coding Agent, built on Kilo Code). */
export const Surge = {
  display: "Monster Coding Agent",
  short: "Monster",
  edition: "Monster",
  maintainer: "AL4AL",
  upstream: "https://github.com/Kilo-Org/kilocode",
  repo: "https://github.com/AL4AL/kilocode",
  tagline: "Meet the final future state of coding agents, right here. Built on Kilo Code.",
  vscodeExtensionId: "al4al.monster-coding-agent",
} as const

export function surgeVersion(base: string) {
  return `${base}+monster (${Surge.display} · ${Surge.maintainer}, built on Kilo Code)`
}
