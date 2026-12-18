// BAD-1987 (FORK.md "Share a bot by GitHub username"): on Blackfish Cloud an account is a GitHub
// account, so a bot is shared with a GitHub login too. It waits on the list as a `github` share until
// that login signs in; the connector Worker resolves it by the login its connector token carries.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

// GitHub's own login rule: letters, digits and single hyphens, 39 at most, no hyphen at either end.
const GITHUB_LOGIN = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/

/** A typed GitHub login (a leading @ dropped) as a share stores it, lower case; null when it is none. */
export function normalizeShareGitHubLogin(raw: string): string | null {
  const login = raw.trim().replace(/^@/, '').toLowerCase()
  return GITHUB_LOGIN.test(login) ? login : null
}

export const BotShareGitHubLoginSchema = lazyZodSchema(() => z.string().regex(GITHUB_LOGIN))

export const BotGitHubShareSchema = lazyZodSchema(() =>
  z.object({
    kind: z.literal('github'),
    shareId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    githubLogin: BotShareGitHubLoginSchema,
    addedAt: z.number()
  })
)
export type BotGitHubShare = z.infer<typeof BotGitHubShareSchema>

/** How a GitHub share is named in a list: its login with an @. */
export function botShareGitHubLabel(githubLogin: string): string {
  return `@${githubLogin}`
}

type ShareEntry = { kind: string; shareId: string; githubLogin?: string }

/** The list with a `github` share for each login not on it yet; `full` throws past the cap. */
export function withBotShareGitHubInvites<T extends ShareEntry>(
  shares: readonly T[],
  logins: readonly string[],
  mint: () => { shareId: string; addedAt: number },
  full: (count: number) => void
): (T | BotGitHubShare)[] {
  const next: (T | BotGitHubShare)[] = [...shares]
  for (const raw of logins) {
    const githubLogin = normalizeShareGitHubLogin(raw)
    if (!githubLogin || next.some((share) => share.githubLogin === githubLogin)) {
      continue
    }
    full(next.length)
    next.push({ kind: 'github', githubLogin, ...mint() })
  }
  return next
}
