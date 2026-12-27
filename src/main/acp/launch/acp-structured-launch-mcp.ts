import { ORCA_ACP_DIRECT_MCP_AGENT_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { McpServer } from '../generated/acp-protocol.generated'
import { deliverHostMcpServersBesideConfig } from '../../mcp-servers/session-host-mcp-delivery'
import type { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { acpLaunchServers } from '../../bots/tools/bot-tools-acp'
import { acpSpecRelays } from '../process/acp-relay-work-markers'
import type { AcpLaunchSpec } from './acp-launch-contract'
import { childEnvironmentView } from './acp-structured-launch-skill-roots'
import {
  forkMcpAcpOwnServers,
  type ForkMcpAcpServers
} from '../../fork/mcp-profiles/mcp-codex-acp-launch'
import { FORK_MCP_PROFILE_CHAT_AGENTS } from '../../../shared/fork/mcp-profiles'

export type AcpLaunchMcpInputs = {
  ownServers: McpServer[]
  ownRead: boolean
  tools: SessionMcpTools
  toolsOff: string | undefined
}

export async function loadAcpLaunchMcpInputs(
  spec: Pick<
    AcpLaunchSpec,
    | 'agent'
    | 'botToolsOff'
    | 'directBridgedMcp'
    | 'ownMcpServers'
    | 'privateTempDirectory'
    | 'signIn'
    | 'launchAccount'
    | 'sharedServer'
  > & { dialect?: Parameters<typeof acpSpecRelays>[0]['dialect'] },
  basis: {
    readOnly: StructuredAgentLaunchBasis['readOnly']
    record: { sessionId: string }
    toolServers: StructuredAgentLaunchBasis['toolServers']
  },
  input: {
    cwd: string
    env: Record<string, string>
    envToDelete: readonly string[]
    inherited: NodeJS.ProcessEnv
    launchedVersion: string | null
  }
): Promise<AcpLaunchMcpInputs> {
  const { cwd, env, envToDelete, inherited, launchedVersion } = input
  // The agent's own servers, which a same-named server from the host's list leaves running.
  const forkMcp: ForkMcpAcpServers = basis.readOnly
    ? { own: [] }
    : // Fork (FORK.md "MCP profiles", BAD-1228): only the chat's MCP profile's servers.
      await forkMcpAcpOwnServers(
        {
          sessionId: basis.record.sessionId,
          agent: spec.agent,
          cwd,
          // Upstream v1.4.296's agy loader reads only its HTTP/SSE servers; agy loads the rest itself.
          readsOwn: !!spec.ownMcpServers && FORK_MCP_PROFILE_CHAT_AGENTS.includes(spec.agent)
        },
        (await spec.ownMcpServers?.({
          cwd,
          env: childEnvironmentView(env, inherited, envToDelete),
          version: launchedVersion
        })) ?? []
      )
  const ownServers = forkMcp.own
  const tools = await deliverHostMcpServersBesideConfig(basis, spec.agent, {
    env,
    cwd,
    also: ownServers.map((one) => one.name),
    hostOff: !!spec.botToolsOff,
    relays: acpSpecRelays(spec),
    directBridged: spec.directBridgedMcp === true,
    // Fork (BAD-1377): the profile narrows the host list too.
    ...(forkMcp.narrowHost ? { narrow: forkMcp.narrowHost } : {})
  })
  // A loader that needs the agent's version reads nothing without it (a kept agent's launch).
  const ownRead = !spec.ownMcpServers || launchedVersion !== null
  return {
    ownServers,
    ownRead,
    tools,
    toolsOff: tools.servers.length > 0 ? spec.botToolsOff : undefined
  }
}

export function resolveAcpLaunchMcpServers(
  spec: AcpLaunchSpec,
  dataDirectory: string,
  mcp: AcpLaunchMcpInputs,
  env: {
    cwd: string
    env: Record<string, string>
    envToDelete: readonly string[]
    inherited: NodeJS.ProcessEnv
  }
) {
  return acpLaunchServers(mcp.tools, mcp.ownServers, mcp.toolsOff, mcp.ownRead, {
    agent: spec.agent,
    dataDirectory,
    absoluteCommandsIn: spec.absoluteMcpCommands
      ? { env: childEnvironmentView(env.env, env.inherited, env.envToDelete), cwd: env.cwd }
      : undefined
  })
}

export function withDirectBridgedMcpEnv(
  spec: Pick<AcpLaunchSpec, 'agent' | 'directBridgedMcp'>,
  env: Record<string, string>
): Record<string, string> {
  return spec.directBridgedMcp ? { ...env, [ORCA_ACP_DIRECT_MCP_AGENT_ENV]: spec.agent } : env
}

export function directBridgedMcpEnvToDelete(
  spec: Pick<AcpLaunchSpec, 'directBridgedMcp'>
): string[] {
  return spec.directBridgedMcp ? [] : [ORCA_ACP_DIRECT_MCP_AGENT_ENV]
}
