// BAD-1873 (FORK.md "A reversible question goes ahead"): `orca fleet defaults`, the asks this host's
// bots had answered by default. Read only; the owner's to review.
import { defineMethod } from '../../core'
import {
  FORK_ITEM_GO_AHEAD_LIST_METHOD,
  ItemGoAheadListParams,
  type ForkItemGoAheadSettings,
  type ItemGoAheadListResult
} from '../../../../../shared/fork/item-go-ahead'

const DEFAULT_DAYS = 30

export const FORK_ITEM_GO_AHEAD_METHODS = [
  defineMethod({
    name: FORK_ITEM_GO_AHEAD_LIST_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ItemGoAheadListParams,
    handler: async (params, { runtime }): Promise<ItemGoAheadListResult> => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: GlobalSettings includes ForkItemGoAheadSettings.
      const settings = runtime.parts.host.requireStore().getSettings() as ForkItemGoAheadSettings
      const enabled = settings.forkItemGoAhead === true
      const botIds = runtime.parts.bots.records.list().map((bot) => bot.id)
      const store = await runtime.parts.bots.botItems.existingStore()
      const taken = store
        ? await store.forkGoAheadTaken(botIds, Date.now(), params.days ?? DEFAULT_DAYS)
        : []
      return { taken, enabled }
    }
  })
] as const
