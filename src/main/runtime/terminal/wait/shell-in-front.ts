import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import type { LaunchedAgentForeground } from './launched-agent-foreground-verdict'

/** Fork (BAD-2348): the one check before Orca types text meant for an agent. True only on the host's own
 *  proof, since a wrong hold silences a running agent: a host that can't tell keeps its text coming. */
export async function isShellInFront(
  agents: {
    readLaunchedAgentForeground(
      ptyId: string,
      agent: TuiAgent | null
    ): Promise<LaunchedAgentForeground>
  },
  ptyId: string,
  agent: TerminalAgent | null
): Promise<boolean> {
  return (
    (await agents.readLaunchedAgentForeground(ptyId, isTuiAgent(agent) ? agent : null)) === 'shell'
  )
}

export function shellInFrontRefusal(handle: string): OrchestrationError {
  return new OrchestrationError(
    'agent_not_in_foreground',
    `The agent in terminal ${handle} has exited and a shell is in front, where the text would run as commands, so it was not submitted. Start the agent there again or use another terminal, then send again.`
  )
}
