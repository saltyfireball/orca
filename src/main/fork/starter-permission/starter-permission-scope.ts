// FORK.md "A start never runs wider than the chat that asked" (BAD-2195): a worker, `agent launch`
// or `terminal create` from a chat runs in a scope holding that chat's permission mode. The two places every launch goes
// through (the terminal plan, chat creation) read it last, after a `--profile`'s own mode. A caller
// that is no chat of this host (a terminal, a paired computer) has no known mode and sets no limit.
import { AsyncLocalStorage } from 'node:async_hooks'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID as MODE } from '#shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import {
  isAgentChatPermissionChoice,
  type AgentChatPermissionChoice
} from '#shared/agent-launch/permissions/agent-chat-permission-values'
import {
  readLaunchPermissionChoice,
  resolveAgentPermission,
  type AgentPermissionSettings
} from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import { agentArgsSetPermission } from '#shared/agent-launch/permissions/agent-permission-args'
import { reconcileAgentChoiceArgsDetailed } from '#shared/agent-launch/choices/agent-choice-reconciliation'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { AgentLaunchPreferences } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  forkLowerChatMode,
  forkLowerTerminalMode,
  forkPermissionModeLimits
} from '#shared/fork/lower-permission-mode'
import type { RpcContext } from '../../runtime/rpc/core'
import { chatPermissionNow } from '../../runtime/rpc/methods/orchestration/worker/start/worker-chat-permission'

type LimitSettings = AgentPermissionSettings & {
  agentDefaultArgs?: Partial<Record<TuiAgent, string>>
}

type Limit = {
  mode: AgentChatPermissionChoice
  settings: () => LimitSettings
  /** Set once the start answered, so nothing it left running keeps the limit. */
  ended: boolean
}

const scope = new AsyncLocalStorage<Limit>()

function currentLimit(): Limit | undefined {
  const limit = scope.getStore()
  return limit?.ended ? undefined : limit
}

export async function runWithinStarterPermission<T>(
  mode: AgentChatPermissionChoice | undefined,
  settings: () => LimitSettings,
  run: () => Promise<T>
): Promise<T> {
  if (mode === undefined || !forkPermissionModeLimits(mode)) {
    return run()
  }
  const limit: Limit = { mode, settings, ended: false }
  try {
    return await scope.run(limit, run)
  } finally {
    limit.ended = true
  }
}

/** The mode of the chat on this host whose agent ran the orca CLI; undefined for any other caller. */
export function forkCallingChatMode(
  context: Pick<RpcContext, 'caller' | 'orchestrationCompatibilityEvidence'>
): AgentChatPermissionChoice | undefined {
  const session = context.orchestrationCompatibilityEvidence?.agentSessionId
  return context.caller?.kind === 'local-cli' && session !== undefined && isOrcaSessionId(session)
    ? chatPermissionNow(session)?.mode
    : undefined
}

type CallerContext = Pick<RpcContext, 'caller' | 'orchestrationCompatibilityEvidence' | 'runtime'>

/** Hook in agent-launch.ts around the launch itself. */
export function withinCallingChatMode<T>(
  context: CallerContext,
  run: () => Promise<T>
): Promise<T> {
  return runWithinStarterPermission(
    forkCallingChatMode(context),
    () => context.runtime.parts.host.requireStore().getSettings(),
    run
  )
}

type TerminalLaunch = {
  startupAgent?: string
  launchPreferences?: AgentLaunchPreferences
  agentArgs?: string | null
}

type Named = Readonly<Record<string, unknown>> | undefined

/** Arguments outrank a launch's mode, so a permission flag among them, the launch's own or the
 *  owner's from Settings, is taken out. Settings' arguments then ride as the launch's own, which
 *  outrank its model and effort too, so those it names go as well. Undefined changes nothing. */
function argsWithoutPermission(
  agent: TuiAgent,
  own: string | null | undefined,
  settings: string | undefined,
  named: Named
): string | null | undefined {
  const args = own === undefined ? settings : own
  if (!args || !agentArgsSetPermission(agent, args)) {
    return undefined
  }
  const outranked = (name: 'model' | 'effort'): string | undefined => {
    const value = own === undefined ? named?.[name] : undefined
    return typeof value === 'string' ? value : undefined
  }
  const model = outranked('model')
  const effort = outranked('effort')
  const { userArgs } = reconcileAgentChoiceArgsDetailed({
    agent,
    userArgs: args,
    choices: {},
    mode: 'choice-edit',
    keys: new Set(['permissionMode', ...(model ? ['model'] : []), ...(effort ? ['effort'] : [])]),
    // A choice named in the patch takes its flag out of the text.
    patch: {
      permissionMode: 'ask',
      ...(model ? { model } : {}),
      ...(effort ? { options: { effort } } : {})
    },
    sourceEdit: true
  })
  return agentArgsSetPermission(agent, userArgs) ? null : userArgs
}

export function limitTerminalLaunch<O extends TerminalLaunch, S>(launch: {
  opts: O
  sessionOptions: Readonly<Record<string, S | string>> | undefined
}): { opts: O; sessionOptions: Readonly<Record<string, S | string>> | undefined } {
  const { sessionOptions } = launch
  const limit = currentLimit()
  const agent = launch.opts.startupAgent
  if (!limit || !isTuiAgent(agent)) {
    return launch
  }
  const asked =
    readLaunchPermissionChoice(sessionOptions ?? launch.opts.launchPreferences) ??
    resolveAgentPermission(agent, limit.settings()).choice
  const mode = forkLowerTerminalMode(agent, limit.mode, asked)
  if (mode === undefined) {
    return launch
  }
  const agentArgs = argsWithoutPermission(
    agent,
    launch.opts.agentArgs,
    limit.settings().agentDefaultArgs?.[agent],
    sessionOptions ?? launch.opts.launchPreferences
  )
  const opts = agentArgs === undefined ? launch.opts : { ...launch.opts, agentArgs }
  return sessionOptions
    ? { opts, sessionOptions: { ...sessionOptions, [MODE]: mode } }
    : { opts: { ...opts, launchPreferences: { ...opts.launchPreferences, mode } }, sessionOptions }
}

/** `orca terminal create --command codex`: a bare agent name the terminal plan read as that agent. It
 *  names no agent itself, so it is held here, once the plan knows it. */
export function limitBareAgentLaunch<O extends TerminalLaunch>(opts: O, agent: TuiAgent): O {
  if (opts.startupAgent) {
    return opts
  }
  const { launchPreferences, agentArgs } = limitTerminalLaunch({
    opts: {
      startupAgent: agent,
      launchPreferences: opts.launchPreferences,
      agentArgs: opts.agentArgs
    },
    sessionOptions: undefined
  }).opts
  return {
    ...opts,
    ...(launchPreferences ? { launchPreferences } : {}),
    ...(agentArgs === undefined ? {} : { agentArgs })
  }
}

/** Hook around an RPC handler that starts a terminal for its caller. */
export function forkWithinCallerMode<P, C extends CallerContext, R>(
  handler: (params: P, context: C) => Promise<R>
): (params: P, context: C) => Promise<R> {
  return (params, context) => withinCallingChatMode(context, () => handler(params, context))
}

/** A finished worker's conversation resumed for a follow-up: held to the chat that sent it now. */
export function limitTerminalResume(
  agent: string,
  launchPreferences: AgentLaunchPreferences | undefined
): AgentLaunchPreferences | undefined {
  const resumed = { startupAgent: agent, launchPreferences }
  return limitTerminalLaunch({ opts: resumed, sessionOptions: undefined }).opts.launchPreferences
}

export function limitChatCreate<
  P extends { agent: string; options?: Readonly<Record<string, string>> }
>(params: P): P {
  const limit = currentLimit()
  const asked = params.options?.[MODE]
  if (!limit || !isAgentChatPermissionChoice(asked)) {
    return params
  }
  const mode = forkLowerChatMode(params.agent, limit.mode, asked)
  return mode === undefined || mode === asked
    ? params
    : { ...params, options: { ...params.options, [MODE]: mode } }
}
