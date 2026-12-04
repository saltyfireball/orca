// Limit stops (FORK.md, BAD-1266): `orca chat continue`, through the host's fork.chat.continue RPC
// (on the paired server --environment names). The account is named the way `orca account move`
// takes it, resolved against that host's accounts.
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  FORK_CHAT_CONTINUE_METHOD,
  forkChatContinueText,
  type ForkChatContinueResult
} from '../../shared/fork/limit-stop'
import { forkAgentSendCallerParams } from '../../shared/fork/agent-send-caller'
import { resolveAccount } from './account-move-handlers'

export const FORK_CHAT_CONTINUE_HANDLERS: Record<string, CommandHandler> = {
  'chat continue': async (ctx) => {
    const account = getOptionalStringFlag(ctx.flags, 'account')
    const model = getOptionalStringFlag(ctx.flags, 'model')
    const response = await ctx.client
      .call<ForkChatContinueResult>(FORK_CHAT_CONTINUE_METHOD, {
        id: getRequiredStringFlag(ctx.flags, 'id'),
        ...(account !== undefined ? { accountId: await resolveAccount(ctx, account) } : {}),
        ...(model ? { model } : {}),
        // BAD-1439: an agent's continue is the agent's; the host refuses its --account and --model.
        ...forkAgentSendCallerParams(process.env, ctx.client.isRemote)
      })
      .catch((error: unknown) => {
        if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca host cannot continue chats from the CLI yet. Update it and try again.'
          )
        }
        throw error
      })
    const result = response.result
    // A chat that is not stopped is a result, not a failure; anything else that did not continue is.
    if (!result.continued && result.reason !== 'not-stopped' && !ctx.json) {
      throw new RuntimeClientError(
        `chat_${result.reason.replace(/-/g, '_')}`,
        forkChatContinueText(result)
      )
    }
    printResult(response, ctx.json, forkChatContinueText)
  }
}
