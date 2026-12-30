// BAD-2240 (FORK.md "An agent asks before it uses a tab a person opened"): the sites a person allowed,
// for the Settings card, and taking one back.
import { defineMethod } from '../../core'
import {
  ForkBrowserTabGrantForgetParams,
  ForkBrowserTabGrantListParams
} from '#shared/fork/browser-tab-ask'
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
  })
] as const
