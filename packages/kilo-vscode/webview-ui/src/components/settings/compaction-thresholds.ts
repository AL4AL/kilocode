export type Thresholds = Record<string, number | null>

/** Row shape for display: the full provider/model key plus its percent. */
export type Row = { name: string; pct: number }

/**
 * Build the map key for a picked model. This must match the backend lookup,
 * which keys entries by `${providerID}/${model.id}` — model ids may contain
 * slashes, so the key is the joined runtime id, never a split/rejoined guess.
 */
export function key(providerID: string, modelID: string) {
  return `${providerID}/${modelID}`
}

/** Clamp percent text to the schema range, like the global limit field (1-100). Invalid text yields undefined. */
export function clamp(raw: string): number | undefined {
  const text = raw.trim()
  if (!text) return undefined
  const value = Number(text)
  if (!Number.isFinite(value)) return undefined
  return Math.min(100, Math.max(1, value))
}

/** Active (numeric) overrides sorted by key for a stable list; null entries are fallbacks, not overrides. */
export function rows(map: Thresholds | null | undefined): Row[] {
  const out: Row[] = []
  for (const [name, value] of Object.entries(map ?? {})) {
    if (typeof value === "number") out.push({ name, pct: value })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Add or update one model's percent from text. Empty or invalid text is a
 * no-op (undefined) so clearing the text box mid-edit never half-writes;
 * removal goes through clear().
 */
export function set(map: Thresholds | null | undefined, name: string, raw: string): Thresholds | undefined {
  if (!name) return undefined
  const pct = clamp(raw)
  if (pct === undefined) return undefined
  return { ...(map ?? {}), [name]: pct }
}

/**
 * Remove one model's override with an explicit null. Omitting the key would
 * not work: updateConfig deep-merges partials, so omitted keys survive in the
 * draft. Null is the delete sentinel — it leaves the optimistic config, stays
 * in the draft, and is sent on save as an unset path that deletes the key from
 * kilo.jsonc. The backend also treats a surviving null entry as "fall back to
 * the global percent".
 */
export function clear(map: Thresholds | null | undefined, name: string): Thresholds {
  return { ...(map ?? {}), [name]: null }
}
