// BAD-2126 (FORK.md "A skill known to be malicious is refused"): the kill list's `skills` entries.
// An entry names a source repository, a skill package digest, or both; either one matching is enough.
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const REPOSITORY_LIMIT = 512

/** `github.com/owner/name` for every way a skill's source is written; null for anything else. */
export function skillRepositoryKey(source: string): string | null {
  const text = source.trim()
  if (text.length === 0 || text.length > REPOSITORY_LIMIT) {
    return null
  }
  const shorthand = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(text)
  const scp = /^[A-Za-z0-9_.-]+@([A-Za-z0-9.-]+):(?!\/\/)(.+)$/.exec(text)
  let host = 'github.com'
  let path = text
  if (scp) {
    host = scp[1]!
    path = scp[2]!
  } else if (!shorthand) {
    try {
      const url = new URL(text)
      host = url.host
      path = decodeURIComponent(url.pathname)
    } catch {
      return null
    }
  }
  const segments = path.split('/').filter(Boolean)
  // Only GitHub repositories are always two names deep; another host may nest groups.
  const named = /^(?:www\.)?github\.com$/i.test(host) ? segments.slice(0, 2) : segments
  if (!host || named.length < 2) {
    return null
  }
  const repository = named.join('/').replace(/\.git$/i, '')
  return `${host.replace(/^www\./i, '')}/${repository}`.toLowerCase()
}

export const skillKillListEntrySchema = lazyZodSchema(() =>
  z
    .object({
      repository: z
        .string()
        .refine((value) => skillRepositoryKey(value) !== null, 'invalid skill repository')
        .optional(),
      digest: z
        .string()
        .regex(/^[a-f0-9]{64}$/i)
        .transform((value) => value.toLowerCase())
        .optional(),
      reason: z.string().min(1).max(1_024),
      advisoryUrl: z
        .string()
        .url()
        .max(2_048)
        .refine((value) => new URL(value).protocol === 'https:', 'advisory URL must use HTTPS')
        .optional()
    })
    .refine((entry) => entry.repository || entry.digest, 'names no repository and no digest')
)

export type SkillKillListEntry = z.infer<typeof skillKillListEntrySchema>

/** Two entries with one key name the same skills. */
export function skillKillListEntryKey(entry: SkillKillListEntry): string {
  return `skill ${entry.repository ? skillRepositoryKey(entry.repository) : ''} ${entry.digest ?? ''}`
}

export function uniqueSkillKillListEntries(
  entries: readonly (SkillKillListEntry | undefined)[]
): SkillKillListEntry[] {
  const byKey = new Map<string, SkillKillListEntry>()
  for (const entry of entries) {
    if (entry && !byKey.has(skillKillListEntryKey(entry))) {
      byKey.set(skillKillListEntryKey(entry), entry)
    }
  }
  return [...byKey.values()]
}

export function findKilledSkill(
  entries: readonly SkillKillListEntry[],
  skill: { repository?: string | null; digest?: string | null }
): SkillKillListEntry | null {
  const repository = skill.repository ? skillRepositoryKey(skill.repository) : null
  return (
    entries.find(
      (entry) =>
        (entry.digest !== undefined && entry.digest === skill.digest) ||
        (repository !== null &&
          entry.repository !== undefined &&
          skillRepositoryKey(entry.repository) === repository)
    ) ?? null
  )
}
