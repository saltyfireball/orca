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

/** Spread into a new automation: who the create call came from; nothing outside a call (unknown). */
export function forkAutomationCreateMaker(): { forkMaker?: AutomationMaker } {
  const maker = scope.getStore()
  return maker ? { forkMaker: maker } : {}
}

function aim(bot: Automation['bot']): string {
  return JSON.stringify(bot ? [bot.botId, bot.runsIn, bot.chat?.sessionId ?? null] : null)
}

/** The editor becomes the maker when its patch changes the prompt, the bot or where it runs. */
export function forkStampAutomationMaker(
  current: Pick<Automation, 'prompt' | 'bot'>,
  patch: AutomationUpdateInput
): void {
  const maker = scope.getStore()
  if (!maker) {
    return
  }
  const prompt = patch.prompt !== undefined && patch.prompt !== current.prompt
  const bot = patch.bot !== undefined && aim(patch.bot) !== aim(current.bot)
  if (prompt || bot) {
    patch.forkMaker = maker
  }
}
