// Limit carry-on (FORK.md, BAD-1059): a chat or worker stopped by a usage limit carries on without a
// person. Its settings and the choice of another Claude account with room. Pure; the wiring is in src/main/fork/limit-resume/limit-carry-on.ts.
import type { ForkGlobalSettings } from './fork-global-settings'

export type LimitSwitchMode = 'off' | 'auto'

export type LimitSwitchSettings = {
  mode: LimitSwitchMode
  /** A token account shows no usage, so it is never a target unless this is on. */
  toTokenAccounts: boolean
  /** A key account bills per use, so it is never a target unless this is on. */
  toApiKeys: boolean
}

export type LimitSwitchSettingsSource =
  | Partial<
      Pick<
        ForkGlobalSettings,
        'forkLimitSwitchAccount' | 'forkLimitSwitchToTokenAccounts' | 'forkLimitSwitchToApiKeys'
      >
    >
  | null
  | undefined

export function readLimitSwitchSettings(settings: LimitSwitchSettingsSource): LimitSwitchSettings {
  return {
    mode: settings?.forkLimitSwitchAccount === 'off' ? 'off' : 'auto',
    toTokenAccounts: settings?.forkLimitSwitchToTokenAccounts === true,
    toApiKeys: settings?.forkLimitSwitchToApiKeys === true
  }
}

export type LimitSwitchCandidate = {
  /** Null is System default. */
  accountId: string | null
  label: string
  /** A browser sign-in, a subscription token, or an API key. */
  kind: 'browser' | 'token' | 'api-key'
  /** What the account's own usage shows: room, spent, or no reading (token accounts show none). */
  usage: 'room' | 'spent' | 'unknown'
  /** The account hit a limit of its own that has not lifted yet. */
  limitedUntil?: number
  /** BAD-1585: the owner paused it for automatic switching (upstream's `pausedAccounts`). */
  paused?: boolean
}

function allowed(candidate: LimitSwitchCandidate, settings: LimitSwitchSettings): boolean {
  if (candidate.usage === 'spent') {
    return false
  }
  switch (candidate.kind) {
    // Only an account whose usage Orca reads and that shows room.
    case 'browser':
      return candidate.usage === 'room'
    case 'token':
      return settings.toTokenAccounts
    case 'api-key':
      return settings.toApiKeys
  }
}

type LimitSwitchInput = {
  hit: string | null | undefined
  candidates: readonly LimitSwitchCandidate[]
  settings: LimitSwitchSettings
  now: number
}

/** Every account a limited chat could move to were none paused, best first. */
function switchableAccounts(input: LimitSwitchInput): LimitSwitchCandidate[] {
  const rank = { browser: 0, token: 1, 'api-key': 2 } as const
  const usable = input.candidates.filter(
    (candidate) =>
      candidate.accountId !== input.hit &&
      !(candidate.limitedUntil !== undefined && candidate.limitedUntil > input.now) &&
      allowed(candidate, input.settings)
  )
  return [...usable].sort((a, b) => rank[a.kind] - rank[b.kind])
}

/** The account to move a limited chat to, or null. Never the account it hit, never one out of room,
 *  still limited from its own stop or paused by the owner, and by default only a browser sign-in
 *  whose usage shows room. Browser accounts come before token accounts before keys; the first listed
 *  wins a tie. */
export function pickLimitSwitchTarget(input: LimitSwitchInput): LimitSwitchCandidate | null {
  return switchableAccounts(input).find((candidate) => candidate.paused !== true) ?? null
}

/** BAD-1585: the paused accounts that would have taken the chat, when no other account can. */
export function pausedLimitSwitchTargets(input: LimitSwitchInput): LimitSwitchCandidate[] {
  const usable = switchableAccounts(input)
  return usable.some((candidate) => candidate.paused !== true)
    ? []
    : usable.filter((candidate) => candidate.paused === true)
}
