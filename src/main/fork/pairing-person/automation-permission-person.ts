// BAD-1894: an automation's saved permission mode is a chat's launch mode for every run, so an agent
// that saves one wider than the owner's default waits for a person, as a chat switch does (BAD-1822).
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationMaker } from '../../../shared/fork/automation-maker'
import type { AutomationLaunchSetupPatch } from '../../../shared/automations/launch/automation-launch-types'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { applyAutomationLaunchSetupPatch } from '../../../shared/automations/launch/automation-launch-setup'
import { automationLaunchInputs } from '../../../shared/automations/launch/automation-launch-choices'
import { automationCanonicalLaunchSetup } from '../../../shared/automations/launch/automation-canonical-launch-setup'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID as MODE } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { forkPermissionModeWidens } from './chat-permission-person'
import { forkRequirePairingPerson } from './pairing-person-gate'

type GateContext = Parameters<typeof forkRequirePairingPerson>[0] & {
  runtime: {
    structuredAgentSessionLaunchSeedOptions(agent: never): Record<string, string> | undefined
  }
}
type LaunchFields = {
  agentId?: TuiAgent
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
    return ctx.runtime.structuredAgentSessionLaunchSeedOptions(agent as never)?.[MODE]
  } catch {
    // An agent with no chat seed has no owner default here: read as Ask.
    return undefined
  }
}

/** Hook in automations.ts before `automation.create` and `automation.update` save. Returns at once
 *  unless an agent saves a mode wider than both the owner's default for the agent and the mode the
 *  automation already had; then after a person's yes. Throws the refusal. */
export async function forkAutomationPermissionPerson(
  ctx: GateContext,
  maker: AutomationMaker,
  input: LaunchFields & { name?: string },
  current?: Automation
): Promise<void> {
  if (maker.kind !== 'agent') {
    return
  }
  if (
    current &&
    input.agentId === undefined &&
    input.extraAgentArgs === undefined &&
    input.launchSetupPatch === undefined
  ) {
    return
  }
  const agent = input.agentId ?? current?.agentId
  if (!agent) {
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
  const had = current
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
