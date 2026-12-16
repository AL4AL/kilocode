// kilocode_change - new file
export namespace SkillLoaded {
  // Provenance lives only in server memory and is keyed by the exact stored
  // part identity plus a digest of its delivered text. Client-writable message
  // text or metadata can never forge it, and any edit, truncation, or dropped
  // projection fails the digest and falls back to loading normally.
  type Delivery = { name: string; digest: string }
  const deliveries = new Map<string, Delivery>()
  const limit = 2048

  function digest(text: string) {
    return new Bun.CryptoHasher("sha256").update(text).digest("hex")
  }

  export function record(part: string, name: string, text: string) {
    deliveries.delete(part)
    deliveries.set(part, { name, digest: digest(text) })
    const oldest = deliveries.keys().next().value
    if (deliveries.size > limit && oldest !== undefined) deliveries.delete(oldest)
  }

  export function delivered(part: string, text: string) {
    const delivery = deliveries.get(part)
    return delivery && delivery.digest === digest(text) ? delivery.name : undefined
  }

  // Phrase in the stub text only. Detection does not use it: a real body can
  // contain the same phrase. Stubs are recognized by their recorded title.
  export const NOTE = "already loaded earlier in this conversation"

  export function title(name: string) {
    return `Skill already loaded: ${name}`
  }

  // The same block shape the skill tool returns, for skills invoked directly
  // by the user as slash commands. No file list: the command template is
  // built synchronously, unlike the tool path which can scan the skill dir.
  export function wrap(name: string, body: string, dir?: string) {
    return [
      `<skill_content name="${name}">`,
      `# Skill: ${name}`,
      "",
      body.trim(),
      ...(dir
        ? [
            "",
            `Base directory for this skill: ${dir}`,
            "Relative paths in this skill (e.g., scripts/, references/) are relative to this base directory.",
          ]
        : []),
      "</skill_content>",
    ].join("\n")
  }

  export function stub(name: string) {
    return [
      `<skill_content name="${name}">`,
      "# Skill: " + name,
      "",
      `This skill is ${NOTE}. Its instructions are already in your context above, so do not call again.`,
      "</skill_content>",
    ].join("\n")
  }
}
