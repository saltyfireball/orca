// Automation makers (BAD-1129, FORK.md): the maker an `automation.create` or `automation.update` call
// was proven to be, handed from the RPC handler to the store's write so it lands on the record.
import { AsyncLocalStorage } from 'node:async_hooks'
import type {
  Automation,
  AutomationUpdateInput
} from '../../../shared/automations/automation-definition'
import type { AutomationMaker } from '../../../shared/fork/automation-maker'

const scope = new AsyncLocalStorage<AutomationMaker>()

export function runAsForkAutomationMaker<T>(maker: AutomationMaker, run: () => T): T {
  return scope.run(maker, run)
}

const ORCA: AutomationMaker = { kind: 'orca' }

/** Orca's own create (a shared bot's schedule, the Composio events automation), even inside a call. */
export function runAsOrcaAutomationMaker<T>(run: () => T): T {
  return scope.run(ORCA, run)
}

/** Spread into a new automation: who the create call came from; outside any call, Orca itself. */
export function forkAutomationCreateMaker(): { forkMaker: AutomationMaker } {
  return { forkMaker: scope.getStore() ?? ORCA }
}

function aim(bot: Automation['bot']): string {
  return JSON.stringify(bot ? [bot.botId, bot.runsIn, bot.chat?.sessionId ?? null] : null)
}

/** The patch with its editor as the maker when it changes a bot's or a project's prompt, or the
 *  bot or where it runs; an edit outside a call (Orca's own upkeep) keeps the maker. */
export function forkStampAutomationMaker(
  current: Pick<Automation, 'prompt' | 'bot'>,
  patch: AutomationUpdateInput
): AutomationUpdateInput {
  const maker = scope.getStore()
  const prompt = patch.prompt !== undefined && patch.prompt !== current.prompt
  const bot = patch.bot !== undefined && aim(patch.bot) !== aim(current.bot)
  return maker && (prompt || bot) ? { ...patch, forkMaker: maker } : patch
}
