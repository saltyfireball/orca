import { BotGroupDb } from '../runtime/orchestration/db/bot-groups/bot-group-store-db'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { noClientBrowserPages } from '../runtime/rpc/testing/no-client-browser-pages.test-fixtures'
import type { RuntimeAutomationCommands } from '../runtime/integrations/automations/runtime-automation-commands'
import type { RuntimeParts } from '../runtime/parts/runtime-part-list'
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

// Upstream v1.4.328 moved the runtime's automation methods to `parts.commands.automations`.
const AUTOMATION_METHODS: Record<string, string> = {
  list: 'listAutomations',
  show: 'showAutomation',
  create: 'createAutomation',
  update: 'updateAutomation',
  delete: 'deleteAutomation',
  runNow: 'runAutomationNow',
  rerun: 'rerunAutomation',
  runForEvent: 'runAutomationForEvent',
  cancelRun: 'cancelAutomationRun',
  listRuns: 'listAutomationRuns',
  listRunsPage: 'listAutomationRunsPage',
  showRun: 'showAutomationRun',
  ownerPrecondition: 'automationOwnerPrecondition',
  setService: 'setAutomationService'
}

type FlatParts<T> = {
  [Name in keyof RuntimeParts]: Name extends 'bots'
    ? T & { records: T extends { bots: infer Bots } ? Bots : undefined }
    : Name extends 'commands'
      ? T & { automations: RuntimeAutomationCommands }
      : T
}

export function withFlatParts<T extends object>(fake: T): T & { parts: FlatParts<T> } {
  // A bot nobody chose for works the default way (upstream v1.4.326).
  if ('bots' in fake && fake.bots && !('workChoices' in (fake.bots as object))) {
    Object.assign(fake.bots, { workChoices: () => BOT_WORK_CHOICE_DEFAULTS })
  }
  // The dispatcher asks the browser part about every call, so a stand-in without one has no pages.
  const browser = 'browserRpcRouting' in fake ? fake : { ...fake, ...noClientBrowserPages }
  // Every worker start asks who sent it (upstream v1.4.327); a stand-in without an answer has nobody.
  if (!('getOrchestrationDispatchAuthority' in fake)) {
    Object.defineProperty(fake, 'getOrchestrationDispatchAuthority', {
      value: () => null,
      configurable: true
    })
  }
  // The bots part keeps its bots in `records` (upstream v1.4.327).
  const bots = new Proxy(fake, {
    get: (target, name) =>
      Reflect.get(target, name === 'records' && !('records' in target) ? 'bots' : name)
  })
  const automations = new Proxy(fake, {
    get: (target, name) => {
      const flat = typeof name === 'string' ? AUTOMATION_METHODS[name] : undefined
      return Reflect.get(target, flat && flat in target ? flat : name)
    }
  })
  const commands = new Proxy(fake, {
    get: (target, name) =>
      name === 'automations' && !('automations' in target) ? automations : Reflect.get(target, name)
  })
  const answers: Record<string, object> = { browser, bots, commands }
  const parts = new Proxy(
    {},
    {
      get: (_, part) =>
        typeof part === 'string' && Object.hasOwn(answers, part) ? answers[part] : fake
    }
  )
  Object.defineProperty(fake, 'parts', { value: parts, configurable: true, enumerable: true })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the proxies above answer as every part.
  return fake as T & { parts: FlatParts<T> }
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
