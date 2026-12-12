// Fork hooks for worker-start-method.ts, kept here so the upstream file stays within its line
// budget: one namespace import there replaces upstream's startLocalWorker import.
import { startLocalWorker as upstreamStartLocalWorker } from '../../runtime/rpc/methods/orchestration/worker/start/local-worker-start'
import { receivingSidePermission } from '../../runtime/rpc/methods/orchestration/worker/start/worker-chat-permission'

// FORK.md "Agent profiles" (BAD-741): the handler wraps startWorker.
export { forkTaskProfileStart } from '../agent-profiles/agent-profile-task-launch'

type LocalWorkerStartArgs = Parameters<typeof upstreamStartLocalWorker>[0]

/**
 * Fork (BAD-1568): a start that came from a paired requester's chat keeps that requester's own
 * permission decision, held to this host's Settings, instead of the local snapshot.
 */
export function startLocalWorker(args: LocalWorkerStartArgs): Promise<unknown> {
  const parentPermission = receivingSidePermission(
    args.callerSession,
    Boolean(args.chatLineage),
    args.parentPermission,
    {
      carried: args.params.forkCoordinatorPermission,
      agent: args.params.agent,
      settings: () => args.runtime.requireStore().getSettings()
    }
  )
  return upstreamStartLocalWorker({ ...args, parentPermission })
}
