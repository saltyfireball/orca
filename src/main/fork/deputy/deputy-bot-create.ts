// The owner's deputy (BAD-1505): a bot the deputy creates for the owner, on this host, with no Create
// bot card. It is made as the card's Create bot makes one (a template's package, or the seed alone; the
// workspaces it is made for), records the deputy on the new bot, and speaks first as any new bot does.
import type { Bot } from '../../../shared/bot-types'
import { botTemplate } from '../../../shared/bots/create/bot-templates'
import { botFirstKickoff } from '../../../shared/bots/create/bot-import'
import { botMadeForWorkspacesKickoff } from '../../../shared/bots/workspaces/bot-made-for-workspaces'
import type { ForkDeputyActor, ForkDeputyBotCreate } from '../../../shared/fork/deputy'
import { runtimeBotChats } from '../../bots/chats/bot-chat-session'
import { botTemplateCreation } from '../../bots/create/bot-template-create'
import { botShareCreateDeps } from '../../runtime/rpc/methods/bots/sharing/share-create-deps'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

export async function forkDeputyCreateBot(
  runtime: OrcaRuntimeService,
  input: ForkDeputyBotCreate,
  actor: ForkDeputyActor
): Promise<Bot> {
  runtime.parts.bots.records.assertEnabled()
  const forkMadeByDeputy = {
    bot: actor.bot,
    botId: actor.botId,
    ...(actor.ownerName ? { ownerName: actor.ownerName } : {}),
    ...(actor.host ? { host: actor.host } : {}),
    at: Date.now()
  }
  const params = {
    name: input.name,
    ...(input.agent ? { agent: input.agent } : {}),
    seed: input.seed,
    ...(input.handOff ? { handOff: input.handOff } : {})
  }
  const template = input.seed.templateId ? botTemplate(input.seed.templateId) : null
  let bot: Bot
  if (template) {
    // Every skill the template has, as the card offers them ticked.
    const made = botTemplateCreation(botShareCreateDeps(runtime), {
      ...params,
      fromTemplate: { id: template.id, skills: [...template.skills] }
    })
    bot = await made.finish(
      await runtime.parts.bots.records.create(made.params, { ...made.origin, forkMadeByDeputy })
    )
  } else {
    bot = await runtime.parts.bots.records.create(params, { forkMadeByDeputy })
  }
  const first = runtimeBotChats(runtime).sendToChat(
    bot.id,
    'owner',
    input.handOff ? botMadeForWorkspacesKickoff(input.handOff) : botFirstKickoff(bot),
    'bot-created'
  )
  first.catch((error: unknown) => console.warn('[deputy] first-run kickoff failed:', error))
  return bot
}
