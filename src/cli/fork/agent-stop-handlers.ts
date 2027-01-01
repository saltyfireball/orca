// BAD-1094 (FORK.md "Stop a chat's turn from the CLI"): `orca agent stop`, through the host's
// fork.agent.stop RPC (on the paired server --environment names).
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { forkAgentSendCallerParams } from '#shared/fork/agent-send-caller'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  FORK_AGENT_STOP_METHOD,
  forkAgentStopText,
  type ForkAgentStopResult
} from '../../shared/fork/agent-chat-stop'

export const FORK_AGENT_STOP_HANDLERS: Record<string, CommandHandler> = {
  'agent stop': async (ctx) => {
    const response = await ctx.client
      .call<ForkAgentStopResult>(FORK_AGENT_STOP_METHOD, {
        id: getRequiredStringFlag(ctx.flags, 'id'),
        ...forkAgentSendCallerParams(process.env, ctx.client.isRemote)
      })
      .catch((error: unknown) => {
        if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca host cannot stop chats from the CLI yet. Update it and try again.'
          )
        }
        throw error
      })
    const result = response.result
    // A chat with no turn running is a result, not a failure; anything else that did not stop is.
    if (!result.stopped && result.reason !== 'not-running' && !ctx.json) {
      throw new RuntimeClientError(
        `chat_${result.reason.replace(/-/g, '_')}`,
        forkAgentStopText(result)
      )
    }
    printResult(response, ctx.json, forkAgentStopText)
  }
}
