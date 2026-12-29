// BAD-2214 (FORK.md "Plan entered from Full access"): a Claude Code before 2.1.269 that was started
// with --dangerously-skip-permissions runs writing tools in Plan without asking, so nothing reaches
// Orca's own Plan rule. On such a version Plan gets a process started without the flag, and leaving
// Plan one started with it (that Claude refuses a later switch to bypass). A newer Claude switches
// in place as before. The chat says once per version that its Claude is outdated.
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { writeStructuredAgentSessionOrcaNote } from '../../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { agentSessionHostStatusBody } from '#shared/agent-session/view/agent-session-host-status-rows'
import {
  CLAUDE_CLI_FLAG_PROBE_BUDGET_MS,
  CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS,
  type ClaudeCliFlag,
  type ClaudeCliFlagCheck,
  type ClaudeCliFlagFact
} from '../../claude/cli-capabilities/claude-cli-flag-support'
import {
  claudeVersionReaches,
  parseClaudeCliVersion
} from '../../claude/cli-capabilities/claude-hook-event-versions'
import { keptClaudeAgentRelay } from '../../claude/relay/claude-kept-agent-connection'
import type { ClaudeSession } from '../../claude/structured/claude-structured-session-state'

const FULL_ACCESS_FLAG = 'dangerously-skip-permissions'

/** The first release whose Plan holds a process started with the flag (2.1.268 still wrote). */
export const CLAUDE_PLAN_HOLDS_FULL_ACCESS: ClaudeCliFlag = {
  option: 'plan holds --dangerously-skip-permissions',
  firstVersion: '2.1.269'
}

export type ForkClaudePlanLaunch = {
  /** Whether Plan holds this binary's Full access; `unknown` is asked again before a Plan message. */
  holds: ClaudeCliFlagFact
  /** Started without the flag its Full access chat asks for, because the chat was in Plan. */
  withoutFlag: boolean
}

type PlanLaunch = {
  options: { extraArgs?: Record<string, string | null>; permissionMode?: unknown }
  cliFlag: ClaudeCliFlagCheck
}

/** Hook (claude-structured-acquisition-launch.ts): takes the flag off a launch in Plan on an old Claude. */
export async function forkClaudePlanLaunch(
  launch: PlanLaunch,
  savedPlan: boolean
): Promise<ForkClaudePlanLaunch | undefined> {
  const { extraArgs } = launch.options
  if (!extraArgs || !Object.hasOwn(extraArgs, FULL_ACCESS_FLAG)) {
    return undefined
  }
  const holds = await launch.cliFlag(
    CLAUDE_PLAN_HOLDS_FULL_ACCESS,
    savedPlan ? CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS : CLAUDE_CLI_FLAG_PROBE_BUDGET_MS
  )
  const withoutFlag = savedPlan && holds === 'unsupported'
  if (withoutFlag) {
    const { [FULL_ACCESS_FLAG]: _flag, ...rest } = extraArgs
    launch.options = { ...launch.options, extraArgs: rest, permissionMode: 'default' }
  }
  return { holds, withoutFlag }
}

type PlanSession = Pick<ClaudeSession, 'connection' | 'forkPlanLaunch' | 'launchIntent'> & {
  translator?: { cliVersion: string | null } | null | undefined
  cliFlag?: ClaudeCliFlagCheck
}

/** The running process's own version where it said one: a kept agent can be older than the binary. */
function planHolds(session: PlanSession): ClaudeCliFlagFact {
  const version = parseClaudeCliVersion(session.translator?.cliVersion)
  if (version === null) {
    return session.forkPlanLaunch?.holds ?? 'unknown'
  }
  return claudeVersionReaches(version, CLAUDE_PLAN_HOLDS_FULL_ACCESS.firstVersion)
    ? 'supported'
    : 'unsupported'
}

/** Hook (claude-structured-options.ts): the next message's mode needs a process started the other way. */
export function forkPlanNeedsOtherProcess(
  session: PlanSession,
  next: 'default' | 'plan' | undefined
): boolean {
  if (next === undefined) {
    return false
  }
  const withoutFlag = session.forkPlanLaunch?.withoutFlag === true
  if (next !== 'plan') {
    return withoutFlag
  }
  if (planHolds(session) !== 'unsupported') {
    return false
  }
  // How a kept agent was started is not known here; its replacement is started for Plan.
  return (
    keptClaudeAgentRelay(session.connection) !== null ||
    (!withoutFlag && session.launchIntent?.permissionMode === 'bypassPermissions')
  )
}

/** Hook (claude-structured-message-options.ts), before Plan is asked for: background work can put the
 *  restart off, and then the message waits for the person instead of running unheld. */
export async function forkAssertPlanHolds(session: PlanSession): Promise<void> {
  if (session.forkPlanLaunch?.holds === 'unknown' && session.cliFlag) {
    const holds = await session.cliFlag(CLAUDE_PLAN_HOLDS_FULL_ACCESS)
    session.forkPlanLaunch = { ...session.forkPlanLaunch, holds }
  }
  if (forkPlanNeedsOtherProcess(session, 'plan')) {
    throw new AgentSessionOptionRejectedError(
      `Claude Code before ${CLAUDE_PLAN_HOLDS_FULL_ACCESS.firstVersion} does not hold Plan back in an agent started with Full access, and this agent has not restarted yet. The message was not sent. Send it again once its background work has ended, or update Claude Code.`
    )
  }
}

const told = new Map<string, string>()

/** Hook (mcp-down-hooks.ts, each root init): an outdated Claude is named in its chat, once per version. */
export function forkClaudeOutdatedInit(sessionId: string, message: Record<string, unknown>): void {
  const reported = message.claude_code_version
  const version = parseClaudeCliVersion(typeof reported === 'string' ? reported : null)
  const host = getStructuredAgentSessionHost()
  if (
    !host ||
    version === null ||
    told.get(sessionId) === version ||
    claudeVersionReaches(version, CLAUDE_PLAN_HOLDS_FULL_ACCESS.firstVersion)
  ) {
    return
  }
  told.set(sessionId, version)
  // The same id after a restart writes the same row again, not a second one.
  writeStructuredAgentSessionOrcaNote(host, sessionId, `agent-outdated:claude:${version}`, {
    ...agentSessionHostStatusBody('claude-outdated'),
    tone: 'warning'
  }).catch((error: unknown) => {
    told.delete(sessionId)
    console.warn('[fork-plan-mode] could not write the outdated Claude line', error)
  })
}
