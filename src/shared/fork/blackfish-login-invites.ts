// Blackfish Cloud sign-in by invite (BAD-1957, FORK.md "Blackfish Cloud sign-in by invite"): the wire
// of the host methods Settings and `orca cloud invite` use to list, add and revoke the signed-in
// owner's invites at login.<domain>.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { pairingCallerReportParams } from './pairing-caller-report-params'

export const FORK_CLOUD_INVITES_LIST_METHOD = 'fork.cloudInvites.list'
export const FORK_CLOUD_INVITES_ADD_METHOD = 'fork.cloudInvites.add'
export const FORK_CLOUD_INVITES_REVOKE_METHOD = 'fork.cloudInvites.revoke'
// BAD-2048: an owner drops an install's claim on login.<domain> (POST /v1/machines/release).
export const FORK_CLOUD_INVITES_RELEASE_INSTALL_METHOD = 'fork.cloudInvites.releaseInstall'

/** An install id as the desktop makes it and login.<domain> takes it (desktop-auth.ts MACHINE_ID). */
export const FORK_CLOUD_INSTALL_ID = /^[A-Za-z0-9_-]{16,64}$/

/** BAD-1999: the list takes the caller report alone, so an agent's list is refused as its add is. */
export const ForkCloudInviteListParams = lazyZodSchema(() =>
  z.object({ ...pairingCallerReportParams() }).strict()
)
export const ForkCloudInviteAddParams = lazyZodSchema(() =>
  z.object({ invitee: z.string().trim().min(1).max(320), ...pairingCallerReportParams() }).strict()
)
export const ForkCloudInviteRevokeParams = lazyZodSchema(() =>
  z
    .object({
      id: z.string().min(1).max(80).optional(),
      invitee: z.string().min(1).max(320).optional(),
      ...pairingCallerReportParams()
    })
    .strict()
    .refine(
      (value) => Boolean(value.id) !== Boolean(value.invitee),
      'Give an invite id or an invitee.'
    )
)

export const ForkCloudReleaseInstallParams = lazyZodSchema(() =>
  z
    .object({
      machineId: z.string().trim().regex(FORK_CLOUD_INSTALL_ID, 'Give an install id.'),
      ...pairingCallerReportParams()
    })
    .strict()
)

export type ForkCloudInviteStatus = 'pending' | 'accepted' | 'expired' | 'revoked'

/** One invite as login.<domain> lists it. */
export type ForkCloudInvite = {
  id: string
  /** A GitHub login, `id:<number>` or an email, as stored (lowercased). */
  invitee: string
  kind: 'login' | 'id' | 'email'
  /** `manual` (Settings, the CLI) or `bot-share` (a bot's share list, sourceRef the bot id). */
  source: string
  sourceRef: string | null
  status: ForkCloudInviteStatus
  createdAt: number
  expiresAt: number
  acceptedAt: number | null
  /** The GitHub login that used it. */
  acceptedLogin: string | null
  revokedAt: number | null
}

export type ForkCloudInvitesList = { invites: ForkCloudInvite[] }

/** Why this host cannot reach the invites; the message is shown as is. */
export const FORK_CLOUD_INVITES_NOT_BLACKFISH =
  'Invites are for Blackfish Cloud. Choose Blackfish in Settings > Account and cloud, restart, and sign in.'
export const FORK_CLOUD_INVITES_SIGNED_OUT = 'Sign in to Blackfish Cloud first.'
/** BAD-1999: an agent, a paired device or a bot's teammate asked; the owner acts in Orca. */
export const FORK_CLOUD_INVITES_OWNER_ONLY =
  'Only the owner of this computer manages its Blackfish Cloud invites, in Orca (Settings > Account and cloud) or with `orca cloud invite` in their own terminal.'
export const FORK_CLOUD_INVITES_NOT_OWNER =
  'Only an owner of this Blackfish Cloud (an account on its allow-list) can invite people.'
