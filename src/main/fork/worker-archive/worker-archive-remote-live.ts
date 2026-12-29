// Worker archive (FORK.md, BAD-1031): the workspaces on each paired server that a bot's workers
// made, from this machine's own records of the workers it started there.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { makeCreatorBotOf } from './worker-archive-bot'
import { listRemoteWorkerWorkspaces, remoteWorktreesOfBot } from './worker-archive-remote-bots'

export function forkRemoteBotWorktrees(
  runtime: OrcaRuntimeService,
  bot: string
): (environmentId: string) => readonly string[] {
  let byServer: Map<string, string[]> | null = null
  return (environmentId) => {
    if (!byServer) {
      try {
        const creatorBot = makeCreatorBotOf(runtime)
        byServer = remoteWorktreesOfBot(
          listRemoteWorkerWorkspaces(runtime.parts.orchestration.getOrchestrationDb()),
          (workspace) =>
            creatorBot({
              sessionId: workspace.creatorSessionId,
              paneKey: workspace.creatorPaneKey
            }),
          bot
        )
      } catch {
        byServer = new Map()
      }
    }
    return byServer.get(environmentId) ?? []
  }
}
