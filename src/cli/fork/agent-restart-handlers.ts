// BAD-1508 (FORK.md "Restart a chat's agent"): `orca agent restart`, through the host's
// fork.agent.restart RPC (on the paired server --environment names).
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  FORK_AGENT_RESTART_METHOD,
  forkAgentRestartText,
  type ForkAgentRestartResult
} from '../../shared/fork/agent-restart'
import { forkAgentSendCallerParams } from '../../shared/fork/agent-send-caller'
import { forkCallerReason } from './caller-reason'

export const FORK_AGENT_RESTART_HANDLERS: Record<string, CommandHandler> = {
  'agent restart': async (ctx) => {
    const response = await ctx.client
      .call<ForkAgentRestartResult>(FORK_AGENT_RESTART_METHOD, {
        id: getRequiredStringFlag(ctx.flags, 'id'),
        // BAD-1541: an agent restarts only its own chat without a person.
        ...forkAgentSendCallerParams(process.env, ctx.client.isRemote),
        // BAD-1746: shown in the person's question when this is another chat's agent.
        ...forkCallerReason(ctx.flags)
      })
      .catch((error: unknown) => {
        if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
          throw new RuntimeClientError(
            'incompatible_runtime',
            "This Orca host cannot restart a chat's agent yet. Update it and try again."
          )
        }
        throw error
      })
    const result = response.result
    if (!result.restarted && !ctx.json) {
      throw new RuntimeClientError(
        `chat_${result.reason.replace(/-/g, '_')}`,
        forkAgentRestartText(result)
      )
    }
    printResult(response, ctx.json, forkAgentRestartText)
  }
}
