// Blackfish Cloud sign-in by invite (BAD-1957, FORK.md "Blackfish Cloud sign-in by invite"): list, add
// and revoke the signed-in owner's invites at login.<domain>, behind Settings > Cloud services and
// `orca cloud invite`. BAD-1999: only the owner: this computer's own Orca window, or the orca CLI in a
// person's own terminal here. A bot's teammate and any paired device are refused; an agent's list and
// add are refused, and its revoke (which signs the person out everywhere) waits for a person. BAD-2048:
// releaseInstall drops an install's claim (POST /v1/machines/release), with list and add's rule.
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import {
  FORK_CLOUD_INVITES_ADD_METHOD,
  FORK_CLOUD_INVITES_LIST_METHOD,
  FORK_CLOUD_INVITES_OWNER_ONLY,
  FORK_CLOUD_INVITES_RELEASE_INSTALL_METHOD,
  FORK_CLOUD_INVITES_REVOKE_METHOD,
  ForkCloudInviteAddParams,
  ForkCloudInviteListParams,
  ForkCloudInviteRevokeParams,
  ForkCloudReleaseInstallParams,
  type ForkCloudInvitesList
} from '../../../../../shared/fork/blackfish-login-invites'
import type { PairingCallerReport } from '../../../../../shared/fork/pairing-person'
import {
  addCloudInvite,
  ForkCloudInviteError,
  listCloudInvites,
  releaseCloudInstall,
  revokeCloudInvite
} from '../../../../fork/blackfish-cloud/login-invites'
import { forkPairingAgentCaller } from '../../../../fork/pairing-person/pairing-person-gate'
import { forkLocalOwnerCaller } from '../../../../fork/blackfish-cloud/bot-share-invite-owner'
import { forkRequireOwnerPerson } from '../../../../fork/pairing-person/pairing-person-rpc'

type Gate = { kind: 'refuse-agent' } | { kind: 'ask-person'; detail: string }

/** The owner's own window or terminal goes at once; everyone else is refused or asks a person. */
async function ownerCaller(ctx: RpcContext, report: PairingCallerReport, gate: Gate) {
  // Only this computer's own window and its local orca CLI: a teammate, a paired phone or computer
  // (its window too) and a caller with no identity never reach the owner's cloud account.
  if (!forkLocalOwnerCaller(ctx)) {
    throw new InvalidArgumentError(FORK_CLOUD_INVITES_OWNER_ONLY)
  }
  if (gate.kind === 'ask-person') {
    await forkRequireOwnerPerson(ctx, 'cloud-invite-revoke', report, gate.detail)
    return
  }
  const agent = await forkPairingAgentCaller(ctx, {
    agentMarker: report.callerAgentMarker,
    terminalHandle: report.callerTerminalHandle
  })
  if (agent) {
    throw new InvalidArgumentError(`${FORK_CLOUD_INVITES_OWNER_ONLY} Refused: ${agent} asked.`)
  }
}

async function asOwner<T>(
  ctx: RpcContext,
  report: PairingCallerReport,
  gate: Gate,
  run: () => Promise<T>
): Promise<T> {
  await ownerCaller(ctx, report, gate)
  try {
    return await run()
  } catch (error) {
    throw error instanceof ForkCloudInviteError ? new InvalidArgumentError(error.message) : error
  }
}

const REFUSE_AGENT: Gate = { kind: 'refuse-agent' }

export const FORK_CLOUD_INVITES_METHODS = [
  defineMethod({
    name: FORK_CLOUD_INVITES_LIST_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkCloudInviteListParams,
    handler: async (params, ctx): Promise<ForkCloudInvitesList> =>
      asOwner(ctx, params, REFUSE_AGENT, async () => ({
        invites: await listCloudInvites(ctx.runtime.parts.bots.botCloudAuth)
      }))
  }),
  defineMethod({
    name: FORK_CLOUD_INVITES_ADD_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkCloudInviteAddParams,
    handler: async (params, ctx) =>
      asOwner(ctx, params, REFUSE_AGENT, async () => ({
        invite: await addCloudInvite(ctx.runtime.parts.bots.botCloudAuth, params.invitee)
      }))
  }),
  defineMethod({
    name: FORK_CLOUD_INVITES_REVOKE_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkCloudInviteRevokeParams,
    handler: async (params, ctx) => {
      const { id, invitee } = params
      const detail = id ? `Invite: ${id}.` : `Invitee: ${invitee ?? ''}.`
      return asOwner(ctx, params, { kind: 'ask-person', detail }, async () => ({
        revoked: await revokeCloudInvite(
          ctx.runtime.parts.bots.botCloudAuth,
          id ? { id } : { invitee: invitee ?? '' }
        )
      }))
    }
  }),
  // BAD-2048: an install's claim, dropped so the right install claims its id again; the owner's alone.
  defineMethod({
    name: FORK_CLOUD_INVITES_RELEASE_INSTALL_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkCloudReleaseInstallParams,
    handler: async (params, ctx) =>
      asOwner(ctx, params, REFUSE_AGENT, async () => ({
        released: await releaseCloudInstall(ctx.runtime.parts.bots.botCloudAuth, params.machineId)
      }))
  })
]
