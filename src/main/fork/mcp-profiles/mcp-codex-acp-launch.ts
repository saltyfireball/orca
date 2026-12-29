// FORK.md "MCP profiles" (BAD-1228): the profile on a Codex chat and on an ACP chat.
// - Codex: the launch resolution notes the chat's profile (`forkMcpCodexLaunchProfile`); once the
//   app-server is up, the session start reads the servers its effective config has (every layer,
//   cwd and `-c` flags included) and turns off each one the profile drops in the thread's own
//   config (`forkMcpCodexProfileOff`), as a read-only run turns off all of them.
// - ACP: an agent whose ACP mode connects only the servers Orca sends gets only the kept ones of
//   its own (`forkMcpAcpOwnServers`); one that loads its own config cannot be narrowed.
// A bot's own tools stay, as on a Claude chat. BAD-1377: the host's MCP list is narrowed by the
// same profile before either agent's launch delivers it (mcp-host-list-narrow.ts).
import type { McpServer } from '../../acp/generated/acp-protocol.generated'
import type { CodexAppServerConnection } from '../../codex/app-server/codex-app-server-connection-types'
import {
  codexReadOnlyMcpOff,
  withCodexReadOnlyMcpOff
} from '../../codex/structured/prompts/codex-structured-read-only'
import type { ReadOnlySessionMode } from '../../bots/bot-look-around-policy'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { FORK_MCP_PROFILE_ALL, selectForkMcpServers } from '../../../shared/fork/mcp-profiles'
import {
  forkMcpCannotApply,
  forkMcpChatLaunchChoice,
  forkMcpRecordLaunch
} from './mcp-chat-launch-choice'
import { forkMcpConfig } from './mcp-profiles-service'
import type { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import {
  forkMcpHostRecord,
  forkMcpNarrowHostList,
  type ForkMcpHostNarrowed
} from './mcp-host-list-narrow'

// Upstream's own, re-exported so codex-structured-launch-resolution.ts keeps one fork import line.
export { codexReadOnlyThreadConfig } from '../../codex/structured/prompts/codex-read-only-thread-config'
export { codexOrcaHooksOffArgs } from '../../codex/structured/launch/codex-structured-orca-hooks-off'

/** What a Codex chat's launch carries to its session start. Plain data: the launch is kept.
 *  `host`: the host list's servers the profile kept and left out, when the chat had any. */
export type ForkMcpCodexProfile = {
  sessionId: string
  profile: string
  named: boolean
  host?: Pick<ForkMcpHostNarrowed, 'kept' | 'dropped'>
}

/** The resolution hook: the profile this start narrows to, none for every server or a read-only run
 *  (which turns every server off itself), and the session's servers without the host list's ones
 *  the profile leaves out (BAD-1377). */
/** codex-structured-launch-resolution.ts calls it `fork.codexProfile`, short to stay on one line. */
export { forkMcpCodexLaunchProfile as codexProfile }

export async function forkMcpCodexLaunchProfile(
  sessionId: string,
  cwd: string,
  readOnly: unknown,
  tools: SessionMcpTools
): Promise<{ tools: SessionMcpTools; launch: { forkMcpProfile?: ForkMcpCodexProfile } }> {
  const stock = { tools, launch: {} }
  if (readOnly) {
    return stock
  }
  const launch = await forkMcpChatLaunchChoice(sessionId, 'codex', cwd)
  if (!launch) {
    return stock
  }
  const { profile } = launch.choice
  if (profile === FORK_MCP_PROFILE_ALL) {
    launch.record({ applied: false, servers: [] })
    return stock
  }
  const host = forkMcpNarrowHostList(profile, tools)
  return {
    tools: host.tools,
    launch: {
      forkMcpProfile: {
        sessionId,
        profile,
        named: launch.named,
        ...(tools.hostNames.size > 0 ? { host: { kept: host.kept, dropped: host.dropped } } : {})
      }
    }
  }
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
    ...forkMcpHostRecord(kept, profile.host)
  })
  return Object.fromEntries(
    Object.entries(off).filter(([key]) => !kept.includes(KEY.exec(key)?.[1] ?? ''))
  )
}

export type ForkMcpAcpServers = {
  own: McpServer[]
  /** BAD-1377: the session's servers without the host list's ones the profile leaves out; absent
   *  when no profile applies. */
  narrowHost?: (tools: SessionMcpTools) => SessionMcpTools
}

/**
 * The ACP resolution hook: the agent's own servers this start sends. `readsOwn` is an agent whose
 * ACP mode connects only the client's servers (`AcpLaunchSpec.ownMcpServers`): it gets the kept
 * ones. Any other agent loads its own config, which a named profile refuses.
 */
export async function forkMcpAcpOwnServers(
  input: { sessionId: string; agent: string; cwd: string; readsOwn: boolean },
  own: readonly McpServer[]
): Promise<ForkMcpAcpServers> {
  const launch = await forkMcpChatLaunchChoice(input.sessionId, input.agent, input.cwd)
  if (!launch) {
    return { own: [...own] }
  }
  const { profile } = launch.choice
  if (profile === FORK_MCP_PROFILE_ALL) {
    launch.record({ applied: false, servers: [] })
    return { own: [...own] }
  }
  if (!input.readsOwn) {
    forkMcpCannotApply(
      { sessionId: input.sessionId, profile, named: launch.named },
      input.agent,
      `${input.agent} loads its own MCP config beside Orca's, which Orca cannot narrow`
    )
    return { own: [...own] }
  }
  const kept = selectForkMcpServers(
    forkMcpConfig(),
    profile,
    own.map((server) => server.name)
  )
  launch.record({ applied: true, servers: kept })
  return {
    own: own.filter((server) => kept.includes(server.name)),
    narrowHost: (tools) => {
      const host = forkMcpNarrowHostList(profile, tools)
      launch.record({ applied: true, ...forkMcpHostRecord(kept, host) })
      return host.tools
    }
  }
}

/** Hook in the Muse and ZCode launches (upstream v1.4.326), which are neither ACP nor narrowable: each
 *  loads its own config, so a named profile refuses the start as it does on such an ACP agent. */
export async function forkMcpOwnConfigLaunch(
  basis: { record: { sessionId: string }; readOnly: unknown },
  agent: string,
  cwd: string
): Promise<void> {
  if (!basis.readOnly) {
    const { sessionId } = basis.record
    await forkMcpAcpOwnServers({ sessionId, agent, cwd, readsOwn: false }, [])
  }
}

/** The launch a Codex chat's thread opens with (BAD-1228): a read-only thread with every MCP server
 *  off, as upstream; any other with the servers its MCP profile drops off too. One call from
 *  codex-structured-session-start.ts, which sits at max-lines (BAD-1640). */
export async function forkCodexMcpOpening<
  T extends {
    readOnly?: ReadOnlySessionMode
    cwd: string
    threadConfig?: Record<string, unknown>
    forkMcpProfile?: ForkMcpCodexProfile
  }
>(
  connection: Pick<CodexAppServerConnection, 'request'>,
  launch: T,
  timeoutMs: number | undefined,
  signal?: AbortSignal
): Promise<T> {
  const profileOff = launch.readOnly
    ? null
    : await waitForPromiseWithSignal(forkMcpCodexProfileOff(connection, launch), signal)
  return profileOff
    ? { ...launch, threadConfig: { ...launch.threadConfig, ...profileOff } }
    : await waitForPromiseWithSignal(withCodexReadOnlyMcpOff(connection, launch, timeoutMs), signal)
}
