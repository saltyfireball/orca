// FORK.md "MCP profiles" (BAD-1228): the profile on a Codex chat and on an ACP chat.
// - Codex: the launch resolution notes the chat's profile (`forkMcpCodexLaunchProfile`); once the
//   app-server is up, the session start reads the servers its effective config has (every layer,
//   cwd and `-c` flags included) and turns off each one the profile drops in the thread's own
//   config (`forkMcpCodexProfileOff`), as a read-only run turns off all of them.
// - ACP: an agent whose ACP mode connects only the servers Orca sends gets only the kept ones of
//   its own (`forkMcpAcpOwnServers`); one that loads its own config cannot be narrowed.
// Servers Orca itself delivers (a bot's tools, the host's MCP list) stay, as on a Claude chat.
import type { McpServer } from '../../acp/generated/acp-protocol.generated'
import type { CodexAppServerConnection } from '../../codex/app-server/codex-app-server-connection-types'
import { codexReadOnlyMcpOff } from '../../codex/structured/prompts/codex-structured-read-only'
import { FORK_MCP_PROFILE_ALL, selectForkMcpServers } from '../../../shared/fork/mcp-profiles'
import {
  forkMcpCannotApply,
  forkMcpChatLaunchChoice,
  forkMcpRecordLaunch
} from './mcp-chat-launch-choice'
import { forkMcpConfig } from './mcp-profiles-service'

/** What a Codex chat's launch carries to its session start. Plain data: the launch is kept. */
export type ForkMcpCodexProfile = { sessionId: string; profile: string; named: boolean }

/** The resolution hook: the profile this start narrows to; none for every server or a read-only run
 *  (which turns every server off itself). */
export async function forkMcpCodexLaunchProfile(
  sessionId: string,
  cwd: string,
  readOnly: unknown
): Promise<{ forkMcpProfile?: ForkMcpCodexProfile }> {
  if (readOnly) {
    return {}
  }
  const launch = await forkMcpChatLaunchChoice(sessionId, 'codex', cwd)
  if (!launch) {
    return {}
  }
  if (launch.choice.profile === FORK_MCP_PROFILE_ALL) {
    launch.record({ applied: false, servers: [] })
    return {}
  }
  return { forkMcpProfile: { sessionId, profile: launch.choice.profile, named: launch.named } }
}

const KEY = /^mcp_servers\.(.+)\.enabled$/

/**
 * The session start hook: `enabled = false` in the thread's config for each server the profile
 * drops; null when the launch has no profile. A config that cannot be read, or a managed layer that
 * keeps a server on, refuses a named profile and runs a default one as stock, saying why.
 */
export async function forkMcpCodexProfileOff(
  connection: Pick<CodexAppServerConnection, 'request'>,
  launch: { cwd: string; forkMcpProfile?: ForkMcpCodexProfile }
): Promise<Record<string, false> | null> {
  const profile = launch.forkMcpProfile
  if (!profile) {
    return null
  }
  let off: Record<string, false>
  try {
    off = await codexReadOnlyMcpOff(connection, launch.cwd)
  } catch {
    forkMcpCannotApply(
      profile,
      'codex',
      "Orca could not read this Codex's MCP servers, or a managed config keeps one on"
    )
    return null
  }
  const names = Object.keys(off).flatMap((key) => KEY.exec(key)?.[1] ?? [])
  const kept = selectForkMcpServers(forkMcpConfig(), profile.profile, names)
  forkMcpRecordLaunch(profile.sessionId, 'codex', profile.profile, {
    applied: true,
    servers: kept
  })
  return Object.fromEntries(
    Object.entries(off).filter(([key]) => !kept.includes(KEY.exec(key)?.[1] ?? ''))
  )
}

/**
 * The ACP resolution hook: the agent's own servers this start sends. `readsOwn` is an agent whose
 * ACP mode connects only the client's servers (`AcpLaunchSpec.ownMcpServers`): it gets the kept
 * ones. Any other agent loads its own config, which a named profile refuses.
 */
export async function forkMcpAcpOwnServers(
  input: { sessionId: string; agent: string; cwd: string; readsOwn: boolean },
  own: readonly McpServer[]
): Promise<McpServer[]> {
  const launch = await forkMcpChatLaunchChoice(input.sessionId, input.agent, input.cwd)
  if (!launch) {
    return [...own]
  }
  const { profile } = launch.choice
  if (profile === FORK_MCP_PROFILE_ALL) {
    launch.record({ applied: false, servers: [] })
    return [...own]
  }
  if (!input.readsOwn) {
    forkMcpCannotApply(
      { sessionId: input.sessionId, profile, named: launch.named },
      input.agent,
      `${input.agent} loads its own MCP config beside Orca's, which Orca cannot narrow`
    )
    return [...own]
  }
  const kept = selectForkMcpServers(
    forkMcpConfig(),
    profile,
    own.map((server) => server.name)
  )
  launch.record({ applied: true, servers: kept })
  return own.filter((server) => kept.includes(server.name))
}
