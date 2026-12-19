// BAD-2008 (FORK.md "Bot model from the CLI"): since upstream v1.4.315 its own `orca bot set` sends
// one bot's agent, model and effort as a `setupEdit` the host validates in one step (and names an
// older host that cannot). A call with only those flags for one bot goes to upstream's handler; the
// fork's handler keeps --all, --clear, a custom ACP agent and its profile, Tidy-up and approver flags.
import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { isBotAgent } from '../../shared/bot-types'
import { CUSTOM_ACP_AGENT } from '../../shared/fork/custom-acp-agents/custom-acp-agent-types'
import type { ForkCustomAcpAgentsListResult } from '../../shared/fork/custom-acp-agents/custom-acp-agents-wire'
import type { HandlerContext } from '../dispatch/dispatch'
import { getOptionalStringFlag } from '../arguments/flags'
import { callCustomAcp } from './custom-acp-agent-handlers'

const UPSTREAM_BOT_SET_FLAGS: ReadonlySet<string> = new Set([
  ...CLI_GLOBAL_FLAGS,
  'bot',
  'agent',
  'model',
  'effort'
])

/** Whether the host lists custom ACP agents at all; a host without them answers no list. */
async function listsCustomAcpAgents(ctx: Pick<HandlerContext, 'client'>): Promise<boolean> {
  try {
    await callCustomAcp<ForkCustomAcpAgentsListResult>(ctx, 'fork.customAcpAgents.list', {})
    return true
  } catch {
    return false
  }
}

/** True when upstream's `bot set` serves the call: one bot, and only its agent, model or effort. */
export async function isUpstreamBotSet(
  ctx: Pick<HandlerContext, 'client' | 'flags'>
): Promise<boolean> {
  if (!ctx.flags.has('bot') || [...ctx.flags.keys()].some((f) => !UPSTREAM_BOT_SET_FLAGS.has(f))) {
    return false
  }
  const agent = getOptionalStringFlag(ctx.flags, 'agent')?.trim()
  // A custom ACP agent (BAD-873) is the fork's, by name or as custom-acp itself (which it refuses).
  if (agent === CUSTOM_ACP_AGENT) {
    return false
  }
  if (!agent || agent === 'bot' || isBotAgent(agent)) {
    return true
  }
  // Any other name is a custom agent's, or the fork's refusal naming both kinds; a host with no
  // custom agents gives upstream's refusal.
  return !(await listsCustomAcpAgents(ctx))
}
