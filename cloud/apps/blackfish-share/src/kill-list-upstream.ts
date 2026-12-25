// BAD-1914: upstream's plugin kill list, read live and merged into Blackfish's own. A plugin either
// list names stays revoked; the served list is dated by the newer of the two, so a client that keeps
// the newest list it has seen takes it. Upstream's list is cached per isolate for an hour; when it
// cannot be read, the last copy this isolate read is used, else Blackfish's list alone, which a
// client holds its cached entries against (plugin-kill-list-service.ts).

export const UPSTREAM_KILL_LIST_URL = 'https://orca.dev/plugins/kill-list.json'
const UPSTREAM_TTL_MS = 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 5_000
const MAX_BYTES = 4 * 1024 * 1024
const MAX_ENTRIES = 4_096
const FUTURE_SKEW_MS = 24 * 60 * 60 * 1000

export type KillListEntry = { pluginKey: string; reason: string; advisoryUrl?: string }
/** BAD-2126: a skill, by its source repository, its package digest, or both. */
export type SkillKillListEntry = {
  repository?: string
  digest?: string
  reason: string
  advisoryUrl?: string
}
export type KillList = {
  version: 1
  generatedAt: string
  plugins: KillListEntry[]
  skills?: SkillKillListEntry[]
}

let cached: { url: string; list: KillList; at: number } | null = null

function isEntry(value: unknown): value is KillListEntry {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const entry = value as Record<string, unknown>
  return (
    typeof entry.pluginKey === 'string' &&
    entry.pluginKey.length > 0 &&
    typeof entry.reason === 'string' &&
    entry.reason.length > 0 &&
    (entry.advisoryUrl === undefined || typeof entry.advisoryUrl === 'string')
  )
}

function isSkillEntry(value: unknown): value is SkillKillListEntry {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const entry = value as Record<string, unknown>
  const named = [entry.repository, entry.digest]
  return (
    named.some((name) => typeof name === 'string' && name.length > 0) &&
    named.every((name) => name === undefined || typeof name === 'string') &&
    typeof entry.reason === 'string' &&
    entry.reason.length > 0 &&
    (entry.advisoryUrl === undefined || typeof entry.advisoryUrl === 'string')
  )
}

/** The `skills` field, left out when it names none: a client that knows no such field sees no change. */
function skillsField(entries: SkillKillListEntry[]): Pick<KillList, 'skills'> {
  return entries.length > 0 ? { skills: entries.slice(0, MAX_ENTRIES) } : {}
}

/** Upstream's list when it has the shape the desktop reads; entries it cannot read are dropped one by one. */
export function readKillList(value: unknown, now = Date.now()): KillList | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const list = value as Record<string, unknown>
  const at = typeof list.generatedAt === 'string' ? Date.parse(list.generatedAt) : Number.NaN
  if (list.version !== 1 || !Number.isFinite(at) || at > now + FUTURE_SKEW_MS) {
    return null
  }
  if (!Array.isArray(list.plugins)) {
    return null
  }
  const plugins = list.plugins.filter(isEntry).map((entry) => ({
    pluginKey: entry.pluginKey,
    reason: entry.reason,
    ...(entry.advisoryUrl ? { advisoryUrl: entry.advisoryUrl } : {})
  }))
  const skills = (Array.isArray(list.skills) ? list.skills : [])
    .filter(isSkillEntry)
    .map((entry) => ({
      ...(entry.repository ? { repository: entry.repository } : {}),
      ...(entry.digest ? { digest: entry.digest } : {}),
      reason: entry.reason,
      ...(entry.advisoryUrl ? { advisoryUrl: entry.advisoryUrl } : {})
    }))
  return { version: 1, generatedAt: list.generatedAt as string, plugins, ...skillsField(skills) }
}

/** Every entry of both lists (Blackfish's first where both name a plugin), dated by the newer. */
export function mergeKillLists(own: KillList, upstream: KillList | null): KillList {
  if (!upstream) {
    return own
  }
  const byKey = new Map<string, KillListEntry>()
  for (const entry of [...own.plugins, ...upstream.plugins]) {
    if (!byKey.has(entry.pluginKey)) {
      byKey.set(entry.pluginKey, entry)
    }
  }
  const generatedAt =
    Date.parse(upstream.generatedAt) > Date.parse(own.generatedAt)
      ? upstream.generatedAt
      : own.generatedAt
  return {
    version: 1,
    generatedAt,
    plugins: [...byKey.values()].slice(0, MAX_ENTRIES),
    // The desktop drops repeats; Blackfish's entries come first.
    ...skillsField([...(own.skills ?? []), ...(upstream.skills ?? [])])
  }
}

async function fetchUpstream(url: string): Promise<KillList | null> {
  const response = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  })
  if (!response.ok) {
    return null
  }
  const text = await response.text()
  return text.length > MAX_BYTES ? null : readKillList(JSON.parse(text))
}

/** Upstream's list, from this isolate's cache when it is under an hour old. */
export async function upstreamKillList(
  url = UPSTREAM_KILL_LIST_URL,
  now = Date.now()
): Promise<KillList | null> {
  if (cached && cached.url === url && now - cached.at < UPSTREAM_TTL_MS) {
    return cached.list
  }
  try {
    const list = await fetchUpstream(url)
    if (list) {
      cached = { url, list, at: now }
      return list
    }
  } catch (error) {
    console.warn('upstream plugin kill list unavailable', error instanceof Error ? error.name : 'unknown')
  }
  return cached?.url === url ? cached.list : null
}
