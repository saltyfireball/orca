import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { createBotAutomationDispatcher } from '../../automations/bot-automation-launch'
import { fakeResults, type fakeSessions } from '../../automations/bot-automation.test-fixture'

/** The real bot dispatcher over fake chats, for a bot nobody chose settings for. */
export const testBotDispatcher = (sessions: ReturnType<typeof fakeSessions>) =>
  createBotAutomationDispatcher(
    sessions,
    fakeResults().results,
    undefined,
    () => BOT_WORK_CHOICE_DEFAULTS
  )
