// BAD-1782 (FORK.md "Owner-only actions"): upstream's workspaceCleanup.applyRules saves new
// cleanup rules (workspaceCleanupPolicy) and runs a removal pass over the workspaces the caller
// names, and workspaceCleanup.deleteOldOrcaChats deletes the previewed chats of deleted workspaces
// and turns on deleteOrcaChatsWithWorkspace. Both write settings `orca settings` holds for a person
// (BAD-1582) and neither went through forkSettingsRpcPerson. No orca command calls them (Settings
// and the old chats dialog do), so a caller the transport does not prove is a person waits for a
// person's yes in the app and is refused with no window; unlike the plain by-hand hold this also
// holds a caller of unknown kind, since these calls delete. The window, a phone and a paired
// window that says it is one go at once. The preview, report and the other reads stay open.
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import type { PairingPersonAction } from '../../../shared/fork/pairing-person'
import { forkRequirePairingPerson } from './pairing-person-gate'

type GateContext = Parameters<typeof forkRequirePairingPerson>[0]

const ACTION: PairingPersonAction = 'workspace-cleanup'

function asRecord(raw: unknown): Record<string, unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each field is read as unknown.
  return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
}

/** What each held method does, in the question. */
export const FORK_WORKSPACE_CLEANUP_HELD: Readonly<Record<string, (params: unknown) => string>> = {
  'workspaceCleanup.applyRules': (raw) => {
    const ids = asRecord(raw).worktreeIds
    const count = Array.isArray(ids) ? ids.length : 0
    return count > 0
      ? `Save new workspace cleanup rules (workspaceCleanupPolicy) and run them now on ${count} workspace${count === 1 ? '' : 's'}, which may remove them.`
      : 'Save new workspace cleanup rules (workspaceCleanupPolicy).'
  },
  'workspaceCleanup.deleteOldOrcaChats': () =>
    "Delete the old Orca chats of deleted workspaces and turn on deleting a workspace's Orca chats with it (deleteOrcaChatsWithWorkspace)."
}

function transportAgent(ctx: GateContext): string {
  if (isAgentRpcCaller(ctx.caller)) {
    return ctx.caller?.kind === 'paired-device'
      ? 'the orca CLI on a paired computer, calling the workspaceCleanup RPC directly'
      : 'the orca CLI on this host, calling the workspaceCleanup RPC directly'
  }
  return 'a caller the host cannot tell is a person, calling the workspaceCleanup RPC'
}

/** Returns at once for a person; for anyone else, after a person's yes. Throws the refusal. */
export async function forkWorkspaceCleanupPerson(
  ctx: GateContext,
  method: string,
  params: unknown
): Promise<void> {
  const detail = FORK_WORKSPACE_CLEANUP_HELD[method]
  if (!detail) {
    return
  }
  await forkRequirePairingPerson(
    ctx,
    ACTION,
    { transportAgent: transportAgent(ctx) },
    detail(params)
  )
}
