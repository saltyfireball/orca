// Fork hook for bot-automation-launch.ts, which sits at max-lines (BAD-1640): a bot automation run's
// message in one call, from upstream's own parts (the deadline or event block, the run card and the
// memory label). A run of an automation its owner didn't make says who did (BAD-1129, BAD-1146): a
// room member session takes the prompt first (the room's frame quotes it); the bot's own chat leads
// with Orca's label and fences the prompt. Built from the parts, never by matching the text. An
// allowed editor's words are theirs (BAD-1592).
import { onceDueAt } from '../../../shared/automation-once'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import { automationRunText } from '../../../shared/fork/automation-maker'
import {
  automationDeadlineBlock,
  automationRunEventBlock,
  type automationEventAsker
} from '../../automations/automation-event-prompt'
import type { BotRunChat } from '../../automations/bot-automation-launch'
import { captureAutomationRunMessage } from '../../automations/automation-run-message-capture'
import { withAutomationRerunContext } from '../../automations/automation-rerun'
import type { AutomationBotLauncher } from '../../automations/launch/automation-launch'
import { automationRunMemoryLabel } from '../../bots/turns/bot-turn-source'
import { automationVoiceOf } from './automation-maker-scope'

type Launch = Parameters<AutomationBotLauncher>[0]

export function runMessage(
  automation: Launch['automation'],
  run: Launch['run'],
  asker: ReturnType<typeof automationEventAsker>,
  destination: BotRunChat,
  target: Launch['target'],
  expiredWait: string
) {
  const maker = automationVoiceOf(automation)
  const onceDue = onceDueAt(automation)
  const room = isBotGroupMemberSession(
    destination.kind === 'session'
      ? destination.sessionId
      : destination.kind === 'bot-chat'
        ? destination.chatId
        : null
  )
  const framed = automationRunText(
    automation.prompt,
    onceDue !== null && run.trigger === 'scheduled'
      ? automationDeadlineBlock(
          automation.prompt,
          onceDue,
          Boolean(automation.on?.length),
          automation.once?.by === undefined,
          expiredWait
        )
      : automationRunEventBlock(run.event, asker),
    {
      name: automation.name,
      maker,
      readerBotId: target.bot.id,
      ...(run.trigger === 'event' && run.event ? { startedBy: run.event.source } : {})
    },
    room
  )
  return {
    // A Rerun's own time (upstream), after the framed text so the prompt's span holds.
    text: withAutomationRerunContext(framed.text, run),
    automationRun: captureAutomationRunMessage(automation, run, asker, framed.span),
    memorySource: automationRunMemoryLabel(automation.name, run.event, maker)
  }
}
