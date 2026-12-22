// Blackfish Cloud sign-in by invite (BAD-1957, FORK.md "Blackfish Cloud sign-in by invite"): the
// owner's invites at login.<domain>, called as this host's signed-in account (runtime.botCloudAuth,
// the call a share's invite email already uses). A bot's share list keeps one invite per person per
// bot (source bot-share, sourceRef the bot id): adding someone creates theirs, removing them or
// deleting the bot revokes it. Only with the provider Blackfish; anywhere else nothing is called.
import { mainSessionFetch } from '../../network/main-session-fetch'
import { OrcaCloudRequestError } from '../../orca-profiles/cloud-auth/profile-cloud-client'
import type { BotInviteCloudCall } from '../../bots/team-share/bot-invite-email'
import type { BotShare } from '../../../shared/bots/bot-team-shares'
import {
  FORK_CLOUD_INVITES_NOT_BLACKFISH,
  FORK_CLOUD_INVITES_NOT_OWNER,
  FORK_CLOUD_INVITES_SIGNED_OUT,
  type ForkCloudInvite
} from '../../../shared/fork/blackfish-login-invites'
import { forkSignInService } from './blackfish-login-config'

const CALL_TIMEOUT_MS = 15_000

export class ForkCloudInviteError extends Error {}

type InviteRequest = { method: 'GET' | 'POST'; path: string; body?: unknown }

async function inviteRequest<T>(
  apiBaseUrl: string,
  accessToken: string,
  request: InviteRequest,
  fetchImpl: typeof fetch
): Promise<T> {
  const response = await fetchImpl(`${apiBaseUrl}${request.path}`, {
    method: request.method,
    headers: {
      authorization: `Bearer ${accessToken}`,
      ...(request.body === undefined ? {} : { 'content-type': 'application/json' })
    },
    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    redirect: 'error',
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS)
  })
  if (response.status === 401) {
    // The session refreshes and retries once.
    throw new OrcaCloudRequestError(401)
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null
  if (!response.ok) {
    const code = typeof body?.error === 'string' ? body.error : `http_${response.status}`
    throw new ForkCloudInviteError(
      code === 'not_an_owner'
        ? FORK_CLOUD_INVITES_NOT_OWNER
        : code === 'invalid_invitee'
          ? 'Give a GitHub name, id:<number> or an email address.'
          : code === 'rate_limited'
            ? 'Too many requests to Blackfish Cloud. Wait a minute.'
            : code === 'too_many_invites'
              ? 'You have too many open invites. Revoke some first.'
              : `Blackfish Cloud refused the invite call (${code}).`
    )
  }
  return body as T
}

/** One invite call as the signed-in owner. Throws a message a person can read. */
export async function callCloudInvites<T>(
  cloudCall: BotInviteCloudCall | null,
  request: InviteRequest,
  fetchImpl: typeof fetch = mainSessionFetch
): Promise<T> {
  const service = forkSignInService()
  if (service.kind !== 'blackfish' || !cloudCall) {
    throw new ForkCloudInviteError(FORK_CLOUD_INVITES_NOT_BLACKFISH)
  }
  const result = await cloudCall((accessToken, apiBaseUrl) => {
    // The call was made for the provider at launch; a switch since then takes a restart.
    if (apiBaseUrl !== service.apiBaseUrl) {
      throw new ForkCloudInviteError(FORK_CLOUD_INVITES_NOT_BLACKFISH)
    }
    return inviteRequest<T>(apiBaseUrl, accessToken, request, fetchImpl)
  })
  if (result.status !== 'ok') {
    throw new ForkCloudInviteError(FORK_CLOUD_INVITES_SIGNED_OUT)
  }
  return result.value
}

export async function listCloudInvites(
  cloudCall: BotInviteCloudCall | null
): Promise<ForkCloudInvite[]> {
  const answer = await callCloudInvites<{ invites: ForkCloudInvite[] }>(cloudCall, {
    method: 'GET',
    path: '/v1/invites'
  })
  return answer.invites
}

export async function addCloudInvite(
  cloudCall: BotInviteCloudCall | null,
  invitee: string,
  source: { source: 'manual' } | { source: 'bot-share'; sourceRef: string } = { source: 'manual' }
): Promise<ForkCloudInvite> {
  const answer = await callCloudInvites<{ invite: ForkCloudInvite }>(cloudCall, {
    method: 'POST',
    path: '/v1/invites',
    body: { invitee, ...source }
  })
  return answer.invite
}

export async function revokeCloudInvite(
  cloudCall: BotInviteCloudCall | null,
  target: { id: string } | { invitee: string }
): Promise<number> {
  const answer = await callCloudInvites<{ revoked: number }>(cloudCall, {
    method: 'POST',
    path: '/v1/invites/revoke',
    body: target
  })
  return answer.revoked
}

/** BAD-2048: drops an install's claim, so the install that names it claims it again at its next mint. */
export async function releaseCloudInstall(
  cloudCall: BotInviteCloudCall | null,
  machineId: string
): Promise<boolean> {
  const answer = await callCloudInvites<{ released: boolean }>(cloudCall, {
    method: 'POST',
    path: '/v1/machines/release',
    body: { machineId }
  })
  return answer.released === true
}

/** Who a bot's share list reaches, as invitees: pending invites' emails and GitHub logins (BAD-1987),
 *  and accounts that have not declined. */
export function botShareInvitees(shares: readonly BotShare[] | undefined): Set<string> {
  return new Set(
    (shares ?? []).flatMap((share) =>
      share.kind === 'github'
        ? [share.githubLogin]
        : share.kind === 'account' && share.declinedAt !== undefined
          ? []
          : // An account shared by login keeps that invite, the one it signed in with.
            [(share.kind === 'account' && share.githubLogin) || share.email]
    )
  )
}

const live = (invite: ForkCloudInvite): boolean =>
  invite.status === 'pending' || invite.status === 'accepted'

type SharesOf = () => readonly BotShare[] | undefined

const syncing = new Map<string, Promise<void>>()

/** After a share list change: the bot's login invites follow its list. Never throws. */
export function forkSyncBotShareLoginInvites(
  runtime: {
    botCloudAuth: BotInviteCloudCall | null
    bots: { list: () => readonly { id: string; shares?: readonly BotShare[] }[] }
  },
  botId: string
): Promise<void> {
  return syncBotShareLoginInvites(
    runtime.botCloudAuth,
    botId,
    () => runtime.bots.list().find((entry) => entry.id === botId)?.shares
  )
}

/** A deleted bot: every login invite made for it is revoked. Never throws. */
export function forkRevokeDeletedBotLoginInvites(
  cloudCall: BotInviteCloudCall | null,
  botId: string
): Promise<void> {
  return syncBotShareLoginInvites(cloudCall, botId, () => undefined)
}

/**
 * Makes the bot's login invites match its share list: one invite for each email or login on it, and every
 * other invite made for the bot revoked (a removed person, or a deleted bot). Calls for one bot run
 * one at a time. Never throws: a share stands whatever the cloud says.
 */
export function syncBotShareLoginInvites(
  cloudCall: BotInviteCloudCall | null,
  botId: string,
  sharesOf: SharesOf
): Promise<void> {
  if (forkSignInService().kind !== 'blackfish' || !cloudCall) {
    return Promise.resolve()
  }
  const previous = syncing.get(botId) ?? Promise.resolve()
  const next = previous.then(() => syncOnce(cloudCall, botId, sharesOf))
  syncing.set(botId, next)
  void next.finally(() => {
    if (syncing.get(botId) === next) {
      syncing.delete(botId)
    }
  })
  return next
}

async function syncOnce(
  cloudCall: BotInviteCloudCall,
  botId: string,
  sharesOf: SharesOf
): Promise<void> {
  try {
    const wanted = botShareInvitees(sharesOf())
    const made = (await listCloudInvites(cloudCall)).filter(
      (invite) => invite.source === 'bot-share' && invite.sourceRef === botId && live(invite)
    )
    const have = new Set(made.map((invite) => invite.invitee))
    for (const email of wanted) {
      if (!have.has(email)) {
        await addCloudInvite(cloudCall, email, { source: 'bot-share', sourceRef: botId })
      }
    }
    for (const invite of made) {
      if (!wanted.has(invite.invitee)) {
        await revokeCloudInvite(cloudCall, { id: invite.id })
      }
    }
  } catch (error) {
    // An invited person (not an owner) sharing a bot gets not_an_owner: their share still stands.
    console.warn(
      '[bots] Blackfish Cloud sign-in invites not updated for a share:',
      error instanceof Error ? error.message : error
    )
  }
}
