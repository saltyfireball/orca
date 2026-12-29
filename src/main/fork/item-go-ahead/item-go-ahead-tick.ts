// Go ahead on a reversible ask (BAD-1873): on the automation scheduler's minute, with the owner's
// setting on and pause all released, one call to the items store answers every reversible ask whose
// time ran out (item-go-ahead-store.ts), then the answered items' chats get their mail.
import type { Bot } from '../../../shared/bot-types'
import {
  itemGoAheadMinutes,
  type ForkItemGoAheadSettings
} from '../../../shared/fork/item-go-ahead'
import type { BotItemsRemote } from '../../bots/items/bot-items-ops'
import type { BotItemRecord } from '../../bots/items/bot-items-schema'
import { forkPauseAllRefusal } from '../pause-all/pause-all-state'

export type ItemGoAheadTickDeps = {
  settings: () => ForkItemGoAheadSettings | null | undefined
  existingStore: () => Promise<Pick<BotItemsRemote, 'forkGoAheadDue'> | null>
  changed: (items: readonly Pick<BotItemRecord, 'uid' | 'ownerBotId' | 'chatId'>[]) => void
  sendOwedMail: () => Promise<void>
  bots: () => readonly Pick<Bot, 'id' | 'paused'>[]
  paused?: () => string | null
}

let running = false

/** One pass; returns how many asks went ahead. */
export async function itemGoAheadTick(deps: ItemGoAheadTickDeps, now: number): Promise<number> {
  const settings = deps.settings()
  if (settings?.forkItemGoAhead !== true || running) {
    return 0
  }
  if ((deps.paused ?? forkPauseAllRefusal)() !== null) {
    return 0
  }
  const botIds = deps
    .bots()
    .filter((bot) => !bot.paused)
    .map((bot) => bot.id)
  if (botIds.length === 0) {
    return 0
  }
  running = true
  try {
    const store = await deps.existingStore()
    if (!store) {
      return 0
    }
    const answered = await store.forkGoAheadDue(now, itemGoAheadMinutes(settings), botIds)
    if (answered.length > 0) {
      deps.changed(answered)
      await deps.sendOwedMail()
    }
    return answered.length
  } finally {
    running = false
  }
}

type GoAheadRuntime = {
  parts: {
    host: {
      requireStore: () => { getSettings: () => unknown }
    }
    bots: {
      records: { list: () => readonly Bot[] }
      botItems: {
        existingStore: () => Promise<BotItemsRemote | null>
        changed: (items: readonly Pick<BotItemRecord, 'uid' | 'ownerBotId' | 'chatId'>[]) => void
        sendOwedMail: () => Promise<void>
      }
    }
  }
}

/** The scheduler's minute hook (bot-look-around-runtime.ts). */
export function forkItemGoAheadTick(runtime: GoAheadRuntime, now: number): Promise<number> {
  return itemGoAheadTick(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: GlobalSettings includes ForkItemGoAheadSettings.
      settings: () => runtime.parts.host.requireStore().getSettings() as ForkItemGoAheadSettings,
      bots: () => runtime.parts.bots.records.list(),
      existingStore: () => runtime.parts.bots.botItems.existingStore(),
      changed: (items) => runtime.parts.bots.botItems.changed(items),
      sendOwedMail: () => runtime.parts.bots.botItems.sendOwedMail()
    },
    now
  )
}
