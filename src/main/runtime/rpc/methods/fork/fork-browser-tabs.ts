// BAD-2240 (FORK.md "An agent asks before it uses a tab a person opened"): the sites a person allowed,
// for the Settings card, and taking one back.
import { defineMethod } from '../../core'
import {
  ForkBrowserTabGrantForgetParams,
  ForkBrowserTabGrantListParams
} from '#shared/fork/browser-tab-ask'
import type { ForkBrowserChatWordReply } from '#shared/fork/browser-chat-word'
import { forkBrowserCallAsker } from '../../../../fork/browser-tab-person/browser-call-asker'
import { forkBrowserChatWordOf } from '../../../../fork/browser-tab-person/browser-chat-word'
import {
  forkBrowserTabGrants,
  forkForgetBrowserTabGrant
} from '../../../../fork/browser-tab-person/browser-tab-grants'

export const FORK_BROWSER_TABS_METHODS = [
  defineMethod({
    name: 'fork.browserTabs.allowed',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkBrowserTabGrantListParams,
    handler: () => ({ grants: forkBrowserTabGrants() })
  }),
  defineMethod({
    name: 'fork.browserTabs.forget',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkBrowserTabGrantForgetParams,
    handler: ({ id }) => forkForgetBrowserTabGrant(id)
  }),
  // BAD-2285: read by the orca CLI of a chat or terminal here before its command goes to a paired computer.
  defineMethod({
    name: 'fork.browserTabs.caller',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkBrowserTabGrantListParams,
    handler: async (_params, context): Promise<ForkBrowserChatWordReply> => {
      const asker =
        context.caller?.kind === 'local-cli'
          ? await forkBrowserCallAsker(
              context,
              'fork.browserTabs.caller',
              context.orchestrationCompatibilityEvidence
            )
          : null
      return { chat: asker && (await forkBrowserChatWordOf(asker)) }
    }
  })
] as const
