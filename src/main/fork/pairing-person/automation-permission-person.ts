// BAD-1894: an automation's saved permission mode is a chat's launch mode for every run, so an agent
// that saves one wider than the owner's default waits for a person, as a chat switch does (BAD-1822).
import type { Automation } from '#shared/automations/automation-definition'
import { automationMakerOf, type AutomationMaker } from '#shared/fork/automation-maker'
import type { AutomationLaunchSetupPatch } from '#shared/automations/launch/automation-launch-types'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { applyAutomationLaunchSetupPatch } from '#shared/automations/launch/automation-launch-setup'
import { automationLaunchInputs } from '#shared/automations/launch/automation-launch-choices'
import { automationCanonicalLaunchSetup } from '#shared/automations/launch/automation-canonical-launch-setup'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID as MODE } from '#shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { isAgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-values'
import {
  resolveAgentPermission,
  type AgentPermissionSettings
} from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import {
  forkLowerChatMode,
  forkLowerPermissionMode,
  forkLowerTerminalMode,
  forkPermissionModeLimits
} from '#shared/fork/lower-permission-mode'
import { sessionCallerOf } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import { chatPermissionNow } from '../../runtime/rpc/methods/orchestration/worker/start/worker-chat-permission'
import { forkPermissionModeWidens } from './chat-permission-person'
import { forkRequirePairingPerson } from './pairing-person-gate'

type GateContext = Parameters<typeof forkRequirePairingPerson>[0] & {
  runtime: {
    parts: {
      chatHost: {
        structuredAgentSessionLaunchSeedOptions(agent: never): Record<string, string> | undefined
      }
      host: { requireStore(): { getSettings(): AgentPermissionSettings } }
    }
  }
}
type LaunchFields = {
  agentId?: Automation['agentId']
  extraAgentArgs?: string
  launchSetupPatch?: AutomationLaunchSetupPatch
}

/** The mode a run launches at: the picked mode, or one its arguments name (`--dangerously-skip-permissions`). */
function launchMode(
  agent: TuiAgent,
  setup: Parameters<typeof automationLaunchInputs>[1]
): string | undefined {
  const inputs = automationLaunchInputs(agent, setup)
  return (
    inputs.chatSessionOptions?.[MODE] ??
    inputs.sessionOptions?.[MODE] ??
    setup.launchPreferences?.permissionMode
  )
}

function ownerDefault(ctx: GateContext, agent: string): string | undefined {
  try {
    return ctx.runtime.parts.chatHost.structuredAgentSessionLaunchSeedOptions(agent as never)?.[
      MODE
    ]
  } catch {
    // An agent with no chat seed has no owner default here: read as Ask.
    return undefined
  }
}

/** Hook in automations.ts before `automation.create` and `automation.update` save. An agent that
 *  saves a mode wider than both the owner's default for the agent and the mode the automation already
 *  had waits for a person's yes, and any other mode is held to the calling chat's. Throws the refusal. */
export async function forkAutomationPermissionPerson(
  ctx: GateContext,
  maker: AutomationMaker,
  input: LaunchFields & { name?: string; prompt?: string; bot?: unknown },
  current?: Automation
): Promise<void> {
  if (maker.kind !== 'agent') {
    return
  }
  await askForWiderMode(ctx, maker, input, current)
  lowerToCallingChat(ctx, input, current)
}

/**
 * BAD-2195: what a chat saves runs no wider than that chat, so the lower mode is written into the
 * saved setup, with no question. A run as a bot keeps the bot's own mode. An edit of someone else's
 * automation already waited for a person, and a mode wider than the owner's default had a person's
 * yes: both stand.
 */
function lowerToCallingChat(
  ctx: GateContext,
  input: LaunchFields & { prompt?: string; bot?: unknown },
  current: Automation | undefined
): void {
  const session = sessionCallerOf(ctx.orchestrationCaller)
  const limit = session && chatPermissionNow(session.sessionId)?.mode
  const agent = input.agentId ?? current?.agentId
  const changesWork = [
    input.prompt,
    input.agentId,
    input.extraAgentArgs,
    input.launchSetupPatch
  ].some((field) => field !== undefined)
  if (
    !limit ||
    !forkPermissionModeLimits(limit) ||
    // A custom ACP agent runs only as a bot, in the bot's mode; upstream refuses it anywhere else.
    !isTuiAgent(agent) ||
    (input.bot ?? current?.bot) ||
    (current && (!changesWork || automationMakerOf(current).kind !== 'agent'))
  ) {
    return
  }
  let picked: string | undefined
  try {
    picked = launchMode(agent, applyAutomationLaunchSetupPatch(input, current))
  } catch {
    // The save refuses the same setup with its own reason.
    return
  }
  const chatDefault = ownerDefault(ctx, agent)
  if (picked !== undefined && forkPermissionModeWidens(agent, chatDefault, picked)) {
    return
  }
  const terminalDefault = resolveAgentPermission(
    agent,
    ctx.runtime.parts.host.requireStore().getSettings()
  )
  const asked = isAgentChatPermissionChoice(picked)
    ? picked
    : forkLowerPermissionMode(
        isAgentChatPermissionChoice(chatDefault) ? chatDefault : 'full-access',
        terminalDefault.choice
      )
  const mode = forkLowerChatMode(agent, limit, asked) ?? forkLowerTerminalMode(agent, limit, asked)
  if (mode === undefined || mode === picked) {
    return
  }
  const { extraAgentArgs, launchSetupPatch: patch } = input
  if (extraAgentArgs !== undefined) {
    // One save takes its arguments through one field; this is the same text in the patch.
    delete input.extraAgentArgs
  }
  input.launchSetupPatch = {
    ...patch,
    ...(extraAgentArgs !== undefined
      ? { arguments: { kind: 'legacy-extras', value: extraAgentArgs } }
      : {}),
    choices: { ...patch?.choices, permissionMode: mode }
  }
}

async function askForWiderMode(
  ctx: GateContext,
  maker: Extract<AutomationMaker, { kind: 'agent' }>,
  input: LaunchFields & { name?: string },
  current: Automation | undefined
): Promise<void> {
  if (
    current &&
    input.agentId === undefined &&
    input.extraAgentArgs === undefined &&
    input.launchSetupPatch === undefined
  ) {
    return
  }
  const agent = input.agentId ?? current?.agentId
  if (!isTuiAgent(agent)) {
    return
  }
  let asked: string | undefined
  try {
    asked = launchMode(agent, applyAutomationLaunchSetupPatch(input, current))
  } catch {
    // The save refuses the same setup with its own reason.
    return
  }
  const fallback = ownerDefault(ctx, agent)
  if (asked === undefined || !forkPermissionModeWidens(agent, fallback, asked)) {
    return
  }
  const had =
    current && isTuiAgent(current.agentId)
      ? launchMode(current.agentId, automationCanonicalLaunchSetup(current))
      : undefined
  if (had !== undefined && !forkPermissionModeWidens(agent, had, asked)) {
    return
  }
  const name = (current?.name ?? input.name ?? 'an automation').slice(0, 200)
  await forkRequirePairingPerson(
    ctx,
    'chat-permission',
    {
      transportAgent: maker.bot
        ? `an agent of bot ${maker.bot}, saving an automation`
        : 'an agent, saving an automation'
    },
    `Automation "${name}" would start every ${agent} run at ${asked}; your default for ${agent} is ${fallback ?? 'Ask'}${had ? ` and it ran at ${had}` : ''}.`,
    { label: `automation "${name}"`, id: current?.id ?? name }
  )
}
