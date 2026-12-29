// BAD-1861 (FORK.md "An ordinary chat sets a saved wait"): `orca automations create --once --by` from
// an agent chat with no --bot. workspace, as `automation.create` is.
import { defineMethod } from '../../core'
import {
  FORK_CHAT_WAIT_CREATE_METHOD,
  ForkChatWaitCreateParams
} from '../../../../../shared/fork/chat-waits'
import { forkCreateChatWait } from '../../../../fork/chat-waits/chat-wait-create'
import { automationForClient } from '../../automation-rules-for-client'
import { ownerTokenStore } from './fork-owner-token'

export const FORK_CHAT_WAIT_METHODS = [
  defineMethod({
    name: FORK_CHAT_WAIT_CREATE_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkChatWaitCreateParams,
    handler: async (params, context) => ({
      automation: automationForClient(
        await forkCreateChatWait(context, params, ownerTokenStore),
        context
      )
    })
  })
] as const
