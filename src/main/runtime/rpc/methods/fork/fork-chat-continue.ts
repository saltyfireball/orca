// BAD-1266 (FORK.md "Limit stops"): `fork.chat.continue`, behind `orca chat continue`. Each host
// continues its own chats, so a paired server's are reached with --environment.
import { defineMethod } from '../../core'
import {
  FORK_CHAT_CONTINUE_METHOD,
  ForkChatContinueParams,
  type ForkChatContinueResult
} from '../../../../../shared/fork/limit-stop'
import { forkChatContinue } from '../../../../fork/limit-stop/chat-continue'

export const FORK_CHAT_CONTINUE_METHODS = [
  defineMethod({
    name: FORK_CHAT_CONTINUE_METHOD,
    // It may move the chat to another account; every caller that may send to a chat holds this too.
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkChatContinueParams,
    handler: (params, ctx): Promise<ForkChatContinueResult> => forkChatContinue(params, ctx)
  })
] as const
