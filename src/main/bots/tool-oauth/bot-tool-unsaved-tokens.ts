// Fork (BAD-2319): a refresh that rotated the refresh token has spent the saved one, so tokens whose
// save fails stay here, are used from here, and are saved by a later call or at quit.
import { resolve } from 'node:path'
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { onSaveUnsavedSignIns, warnUnsavedSignIn } from '../../credentials/unsaved-sign-ins'
import { onBotToolCredentialEnded } from '../tools/bot-tool-credential-ended'
import { commitBotToolOAuth, type BotToolOAuthEntry } from '../tools/bot-tool-credentials'
import { inTransaction, sameClient, type BotToolOAuthKey } from './bot-tool-oauth'
import { revokeTokens } from './bot-tool-oauth-revoke'

/** `base`: the sign-in the refresh started from, which the save must still find. */
type Unsaved = {
  key: BotToolOAuthKey
  base: BotToolOAuthEntry
  tokens: OAuthTokens
  obtainedAt: number
}
const unsaved = new Map<string, Unsaved>()

const idOf = (key: BotToolOAuthKey): string => `${resolve(key.folder)}\0${key.credentialId}`

// The refresh token too: an earlier unsaved one may have been saved while this refresh ran.
const isBase = (entry: BotToolOAuthEntry, base: BotToolOAuthEntry): boolean =>
  entry.revision === base.revision ||
  (entry.grant === base.grant &&
    entry.url === base.url &&
    entry.record.tokens?.refresh_token !== undefined &&
    entry.record.tokens.refresh_token === base.record.tokens?.refresh_token)

const withTokens = (entry: BotToolOAuthEntry, pending: Unsaved): BotToolOAuthEntry => ({
  ...entry,
  record: {
    ...entry.record,
    tokens: pending.tokens,
    obtainedAt: pending.obtainedAt,
    lost: undefined
  }
})

/** The stored sign-in with the unsaved tokens that stand for it, if any. */
export function withUnsavedTokens<Entry extends BotToolOAuthEntry | null>(
  key: BotToolOAuthKey,
  entry: Entry
): Entry | BotToolOAuthEntry {
  const pending = entry && unsaved.get(idOf(key))
  return entry && pending && isBase(entry, pending.base) ? withTokens(entry, pending) : entry
}

/** Saves refreshed tokens over `base`, or keeps them in memory when the save fails. */
export function saveRefreshedTokens(
  key: BotToolOAuthKey,
  base: BotToolOAuthEntry,
  tokens: OAuthTokens,
  obtainedAt: number
): Promise<void> {
  unsaved.set(idOf(key), { key, base, tokens, obtainedAt })
  return saveUnsavedTokens(key)
}

/** Tries an earlier failed save again; does nothing when there is none. */
export async function saveUnsavedTokens(key: BotToolOAuthKey): Promise<void> {
  if (unsaved.has(idOf(key))) {
    await inTransaction(key, () => saveNow(idOf(key)))
  }
}

function saveNow(id: string): void {
  const pending = unsaved.get(id)
  if (!pending) {
    return
  }
  const { key, base } = pending
  // Stays unset when the entry can't be opened now: that says nothing about the sign-in.
  let found: { entry: BotToolOAuthEntry | null } | undefined
  let saved: BotToolOAuthEntry | null | undefined
  try {
    saved = commitBotToolOAuth(key.folder, key.credentialId, (current) => {
      found = { entry: current }
      return current && isBase(current, base) ? withTokens(current, pending) : undefined
    })
  } catch (error) {
    warnUnsavedSignIn('bot-tool-oauth', error)
    return
  }
  if (saved) {
    unsaved.delete(id)
    return
  }
  if (!found || (found.entry && isBase(found.entry, base))) {
    return
  }
  unsaved.delete(id)
  const current = found.entry
  // Revoked only when no sign-in on the same client (and issuer) stands: some servers end every
  // grant a client has for a user on one revocation, which would end that sign-in too.
  if (
    !current ||
    current.url !== base.url ||
    (current.grant !== base.grant &&
      (!current.record.tokens || !sameClient(current.record, base.record)))
  ) {
    // Removed or signed out while this ran: what it earned must not outlive that.
    void revokeTokens(base.url, { ...base.record, tokens: pending.tokens })
  }
}

onSaveUnsavedSignIns(async () => {
  await Promise.all([...unsaved.values()].map(({ key }) => saveUnsavedTokens(key)))
})
onBotToolCredentialEnded((key) => void saveUnsavedTokens(key))
