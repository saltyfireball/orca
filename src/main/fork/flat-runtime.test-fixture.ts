import { BotGroupDb } from '../runtime/orchestration/db/bot-groups/bot-group-store-db'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { noClientBrowserPages } from '../runtime/rpc/testing/no-client-browser-pages.test-fixtures'
import SyncDatabase from '../sqlite/sync-database'

// Upstream v1.4.324 split the runtime and the orchestration database into named parts. A test's
// stand-in names only the few methods its code calls, so here it answers as every part itself.

const DATABASE_STORES = [
  'botRequestOutcomes',
  'dispatches',
  'inbox',
  'messages',
  'runDeliveries',
  'runs',
  'tasks',
  'workerDispatches',
  'workerStages',
  'workerStarts',
  'workerStops'
] as const

export function withFlatParts<T extends object>(fake: T): T {
  // A bot nobody chose for works the default way (upstream v1.4.326).
  if ('bots' in fake && fake.bots && !('workChoices' in (fake.bots as object))) {
    Object.assign(fake.bots, { workChoices: () => BOT_WORK_CHOICE_DEFAULTS })
  }
  // The dispatcher asks the browser part about every call, so a stand-in without one has no pages.
  const browser = 'browserRpcRouting' in fake ? fake : { ...fake, ...noClientBrowserPages }
  const parts = new Proxy({}, { get: (_, part) => (part === 'browser' ? browser : fake) })
  return Object.defineProperty(fake, 'parts', {
    value: parts,
    configurable: true,
    enumerable: true
  })
}

/** A fake with a real `db` gets upstream's real room store on it. */
export function withFlatStores<T extends object>(fake: T): T {
  if ('db' in fake && fake.db instanceof SyncDatabase && !('botGroups' in fake)) {
    Object.defineProperty(fake, 'botGroups', { value: new BotGroupDb(fake.db), configurable: true })
  }
  for (const store of DATABASE_STORES) {
    if (!(store in fake)) {
      Object.defineProperty(fake, store, { value: fake, configurable: true })
    }
  }
  return fake
}
