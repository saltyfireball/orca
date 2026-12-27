// What the Share dialog draws: the Orca people the agent is shared with, and what the Add field found.
// Slack and GitHub people are Who can ask's, not the Share dialog's.
import { botAccountDisplayName } from '../../../../../shared/bots/chats/bot-home-of'
import {
  BotShareEmailSchema,
  normalizeShareEmail,
  type BotShare
} from '../../../../../shared/bots/sharing/bot-team-shares'
import {
  botShareGitHubLabel,
  normalizeShareGitHubLogin
} from '../../../../../shared/fork/bot-share-github'

/** An Orca account's answer to the share: not yet, Accept, or Decline. */
export type TeamShareAnswer = 'pending' | 'accepted' | 'declined'

export type TeamSharePerson =
  | {
      kind: 'account'
      key: string
      name: string
      email: string
      /** Their answer to the share; unset reads as accepted. */
      answer?: TeamShareAnswer
    }
  | {
      kind: 'invite'
      key: string
      email: string
    }
  // Fork (BAD-1987): a GitHub login not yet signed in to Blackfish Cloud.
  | { kind: 'github'; key: string; login: string }

/** What the Add field offers: an invite for a typed email; the host links it to their Orca account.
 *  Fork (BAD-1987): on Blackfish Cloud, a share with a typed GitHub login too. */
export type TeamShareSuggestion =
  | { kind: 'invite'; key: string; email: string }
  | { kind: 'github'; key: string; login: string }

export type TeamShareOwner = {
  name: string
  email: string
}

/** Asked and not in yet, or declined: nothing to take back, so removing them needs no confirm. */
export function teamSharePersonWaiting(person: TeamSharePerson): boolean {
  return person.kind !== 'account' || (person.answer ?? 'accepted') !== 'accepted'
}

export function teamSharePersonName(person: TeamSharePerson): string {
  return person.kind === 'invite'
    ? person.email
    : person.kind === 'github'
      ? botShareGitHubLabel(person.login)
      : person.name
}

/** The bot's share list as rows, keyed by shareId: an account with its answer, an invite for an email. */
export function teamSharePeople(shares: readonly BotShare[] | undefined): TeamSharePerson[] {
  return (shares ?? []).map((share) =>
    share.kind === 'account'
      ? {
          kind: 'account',
          key: share.shareId,
          name: botAccountDisplayName(share) ?? share.email,
          email: share.email,
          answer:
            share.declinedAt !== undefined
              ? 'declined'
              : share.acceptedAt !== undefined
                ? 'accepted'
                : 'pending'
        }
      : share.kind === 'github'
        ? { kind: 'github', key: share.shareId, login: share.githubLogin }
        : { kind: 'invite', key: share.shareId, email: share.email }
  )
}

/** What the Add field offers: an invite for a typed email not on the list yet, else no match. With
 *  `githubLogins` (the host is on Blackfish Cloud, BAD-1987), a typed GitHub login (or @login) not on
 *  the list yet is offered as a share with that GitHub user. */
export function teamShareSuggestions(
  query: string,
  shares: readonly BotShare[] | undefined,
  githubLogins = false
): TeamShareSuggestion[] | null {
  const email = normalizeShareEmail(query)
  if (email === '') {
    return null
  }
  const listed = shares ?? []
  if (!BotShareEmailSchema.safeParse(email).success) {
    const login = githubLogins ? normalizeShareGitHubLogin(query) : null
    if (!login) {
      return []
    }
    const known = listed.some(
      (share) =>
        (share.kind === 'github' || share.kind === 'account') && share.githubLogin === login
    )
    return known ? [] : [{ kind: 'github', key: `github:${login}`, login }]
  }
  return listed.some((share) => share.kind !== 'github' && share.email === email)
    ? []
    : [{ kind: 'invite', key: email, email }]
}
