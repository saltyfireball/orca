// BAD-2375 (FORK.md "Custom ACP agents"): which saved agent a chat runs and why its next start
// would fail, for the chat's notice. Read from the chat's own pin, never from `custom-acp`.
import { CUSTOM_ACP_AGENT } from '#shared/fork/custom-acp-agents/custom-acp-agent-types'
import type { ForkCustomAcpChatAgent } from '#shared/fork/custom-acp-agents/custom-acp-agents-wire'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { refreshHostAgentBaseEnvironmentAfterMiss } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../runtime/agent-session/launch/structured-agent-launch-support'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { forkCustomAcpAgentNamed, forkCustomAcpAgentNameOfHome } from './custom-acp-agents-host'
import { customAcpProgramMissing } from './custom-acp-program'

/** Null for a chat on another agent, or one that names none. */
export async function forkCustomAcpChatAgent(
  runtime: OrcaRuntimeService,
  host: Pick<StructuredAgentSessionHost, 'deps' | 'reads'>,
  sessionId: string
): Promise<ForkCustomAcpChatAgent | null> {
  const record = host.deps.store.getRecord(sessionId)
  const name = forkCustomAcpAgentNameOfHome(record?.accountHome ?? null)
  if (!name) {
    return null
  }
  if (host.reads.agentRunning(sessionId)) {
    return { name, problem: null }
  }
  const agent = forkCustomAcpAgentNamed(name)
  if (!agent) {
    return { name, problem: 'removed' }
  }
  const missing = async (): Promise<boolean> =>
    customAcpProgramMissing(
      agent.command,
      await resolveHostStructuredAgentLaunchEnvironment(
        CUSTOM_ACP_AGENT,
        runtime.parts.host.requireStore().getSettings()
      )
    )
  const askedAt = Date.now()
  if (!(await missing())) {
    return { name, problem: null }
  }
  // As a start does: a program installed since the shell was last read is found on a second look.
  await refreshHostAgentBaseEnvironmentAfterMiss(askedAt)
  return (await missing())
    ? { name, problem: 'program-missing', command: agent.command }
    : { name, problem: null }
}
