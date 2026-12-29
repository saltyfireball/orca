// Quick task (SLRM-2428, FORK.md): the service bound to this Orca's bots. The router is made the
// way the owner's New bot makes one (its purpose seeded into SOUL.md, no greeting turn), and each
// task starts a new chat on it acting for the owner, as the owner's own new chat would.
import { randomUUID } from 'node:crypto'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { startBotSession } from '../../bots/chats/bot-chat-session'
import { botOfSession } from '../../bots/chats/bot-session-tabs'
import { showBotSessionTab } from '../../bots/chats/bot-session-tab-show'
import { BOT_ORCA_CLI } from '../../bots/turns/bot-orca-cli-command'
import { BotLaunchSchema } from '../../../shared/bots/chats/bot-launch'
import { BOT_AGENTS, type Bot, type BotAgent } from '../../../shared/bot-types'
import { OWNER_ACTS_FOR } from '../../../shared/bots/access/bot-acts-for'
import type { QuickTaskSubmitResult } from '../../../shared/fork/quick-task-contract'
import { readForkQuickTaskConfig } from '../../../shared/fork/quick-task'
import { shortHostName } from '../card-routing/card-route-start'
import { withForkNewChatWait } from '../agent-queue/new-chat-wait'
import {
  findQuickTaskRouter,
  QuickTaskError,
  quickTaskService,
  type QuickTaskRouterInput
} from './quick-task-service'

function isBotAgent(value: string): value is BotAgent {
  return (BOT_AGENTS as readonly string[]).includes(value)
}

async function createRouter(runtime: OrcaRuntimeService, input: QuickTaskRouterInput) {
  if (!isBotAgent(input.agent)) {
    throw new QuickTaskError(
      `The router's agent must be one of ${BOT_AGENTS.join(', ')}, not ${input.agent}.`
    )
  }
  const launch = input.model ? BotLaunchSchema.safeParse({ model: input.model }) : null
  if (launch && !launch.success) {
    console.warn(
      `[quick-task] ${input.agent} does not take model ${input.model}; using its default`
    )
  }
  return runtime.parts.bots.records.create({
    name: input.name,
    agent: input.agent,
    ...(launch?.success ? { launch: launch.data } : {}),
    seed: { purpose: input.purpose, does: input.does }
  })
}

const services = new WeakMap<
  OrcaRuntimeService,
  { submit: (params: unknown) => Promise<QuickTaskSubmitResult> }
>()

/** One service per runtime, so its queue covers the box, the phone and the CLI together. */
export function runtimeQuickTask(runtime: OrcaRuntimeService): {
  submit: (params: unknown) => Promise<QuickTaskSubmitResult>
} {
  let service = services.get(runtime)
  if (!service) {
    service = quickTaskService<Bot>({
      settings: () => runtime.parts.host.requireStore().getSettings(),
      botsEnabled: () => runtime.parts.bots.records.enabled(),
      listBots: () => runtime.parts.bots.records.list(),
      createRouter: (input) => createRouter(runtime, input),
      startChat: (bot, message) =>
        startBotSession(runtime, bot, {
          message: { text: message, clientMessageId: randomUUID() },
          actsFor: { actsFor: [...OWNER_ACTS_FOR] }
        }),
      cli: BOT_ORCA_CLI,
      machine: () => shortHostName(),
      withNewChatWait: withForkNewChatWait
    })
    services.set(runtime, service)
  }
  return service
}

/** Shows a chat the box started, in the main window; false when it is not the router's. */
export async function openQuickTaskChat(
  runtime: OrcaRuntimeService,
  chatId: string
): Promise<boolean> {
  const config = readForkQuickTaskConfig(runtime.parts.host.requireStore().getSettings())
  const bot = findQuickTaskRouter(runtime.parts.bots.records.list(), config.routerBot)
  if (!bot || botOfSession(runtime.parts.bots.records, chatId)?.id !== bot.id) {
    return false
  }
  // In the list of whom the chat was created for: the owner, who submitted the task here.
  await showBotSessionTab(runtime.parts.chats, bot, chatId, { activate: true })
  return true
}
