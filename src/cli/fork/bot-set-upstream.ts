// BAD-2008 (FORK.md "Bot model from the CLI"): since upstream v1.4.315 its own `orca bot set` sends
// one bot's agent, model and effort as a `setupEdit` the host validates in one step (and names an
// older host that cannot). A call with only those flags for one bot goes to upstream's handler; the
// fork's handler keeps --all, --clear, a custom ACP agent and its profile, Tidy-up and approver flags.
// BAD-2197: how a bot works (--code-work, --questions, --all-bots) is upstream's alone.
import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { isBuiltInBotAgent } from '../../shared/bots/core/bot-agents'
import { CUSTOM_ACP_AGENT } from '../../shared/fork/custom-acp-agents/custom-acp-agent-types'
import type { ForkCustomAcpAgentsListResult } from '../../shared/fork/custom-acp-agents/custom-acp-agents-wire'
import type { HandlerContext } from '../dispatch/dispatch'
import { getOptionalStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { callCustomAcp } from './custom-acp-agent-handlers'

const WORK_CHOICE_FLAGS = ['code-work', 'questions', 'all-bots']

export const UPSTREAM_BOT_SET_FLAGS: ReadonlySet<string> = new Set([
  ...CLI_GLOBAL_FLAGS,
  'bot',
  'agent',
  'model',
  'effort',
  ...WORK_CHOICE_FLAGS
])

/** Whether the fork saved a custom ACP agent of this name on the host; one without them has none. */
async function isForkCustomAcpAgent(
  ctx: Pick<HandlerContext, 'client'>,
  name: string
): Promise<boolean> {
  try {
    const { result } = await callCustomAcp<ForkCustomAcpAgentsListResult>(
      ctx,
      'fork.customAcpAgents.list',
      {}
    )
    return result.agents.some((agent) => agent.name === name)
  } catch {
    return false
  }
}

/** True when upstream's `bot set` serves the call: how bots work, or one bot's agent, model or effort. */
export async function isUpstreamBotSet(
  ctx: Pick<HandlerContext, 'client' | 'flags'>
): Promise<boolean> {
  const forkFlags = [...ctx.flags.keys()].filter((flag) => !UPSTREAM_BOT_SET_FLAGS.has(flag))
  if (WORK_CHOICE_FLAGS.some((flag) => ctx.flags.has(flag))) {
    if (forkFlags.length > 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Set --code-work and --questions (with --bot or --all-bots) apart from --${forkFlags.join(', --')}.`
      )
    }
    return true
  }
  if (!ctx.flags.has('bot') || forkFlags.length > 0) {
    return false
  }
  const agent = getOptionalStringFlag(ctx.flags, 'agent')?.trim()
  // A custom ACP agent (BAD-873) is the fork's, by name or as custom-acp itself (which it refuses).
  if (agent === CUSTOM_ACP_AGENT) {
    return false
  }
  if (!agent || agent === 'bot' || isBuiltInBotAgent(agent)) {
    return true
  }
  // Since v1.4.328 any well-formed name passes `isBotAgent`: one the fork saved is the fork's, any
  // other goes to upstream's handler, whose host checks it against its own custom agents.
  return !(await isForkCustomAcpAgent(ctx, agent))
}
