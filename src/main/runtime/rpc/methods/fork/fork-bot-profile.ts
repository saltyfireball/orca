// BAD-1096 (FORK.md "Bot profile from the CLI"): what `orca bot set` needs besides bots.update. A
// bot's purpose (its SOUL.md description) and how many unread requests a pause would drop. Same
// callers as bots.memory.edit and bots.update: no owner-only gate, as neither has one for these.
import {
  FORK_BOT_PURPOSE_SET_METHOD,
  FORK_BOT_UNREAD_REQUESTS_METHOD,
  ForkBotPurposeSetParams,
  ForkBotUnreadRequestsParams,
  type ForkBotPurposeSetResult,
  type ForkBotUnreadRequestsResult
} from '../../../../../shared/fork/bot-soul-purpose'
import { botHomeFolder, localBotHomeFilesystem } from '../../../../bots/workspaces/bot-home'
import { writeBotPurpose } from '../../../../fork/bot-profile/bot-purpose-write'
import { namedOrCallerBot } from '../bots/access/caller-bot'
import { defineMethod, InvalidArgumentError } from '../../core'

export const FORK_BOT_PROFILE_METHODS = [
  defineMethod({
    name: FORK_BOT_PURPOSE_SET_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkBotPurposeSetParams,
    handler: async (params, context): Promise<ForkBotPurposeSetResult> => {
      context.runtime.parts.bots.records.assertEnabled()
      const { bot } = namedOrCallerBot({ botId: params.botId }, context)
      try {
        const changed = await writeBotPurpose(
          { memory: context.runtime.parts.bots.records.memory, filesystem: localBotHomeFilesystem },
          bot,
          botHomeFolder(bot),
          params.purpose
        )
        return { purpose: params.purpose, changed }
      } catch (error) {
        throw new InvalidArgumentError(error instanceof Error ? error.message : String(error))
      }
    }
  }),
  defineMethod({
    // Read before a pause: bots.update drops each of these (dropUnreadBotRequests).
    name: FORK_BOT_UNREAD_REQUESTS_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkBotUnreadRequestsParams,
    handler: (params, context): ForkBotUnreadRequestsResult => {
      const { bot } = namedOrCallerBot({ botId: params.botId }, context)
      return {
        count: context.runtime.parts.orchestration
          .getOrchestrationDb()
          .botRequestOutcomes.listUnreadBotRequests(bot.id).length
      }
    }
  })
] as const
