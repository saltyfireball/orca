// Fork BAD-747: the `steps` an agent sends with `bots.items.add` or `set`. Checked and normalized here;
// with the `forkBotOwnerSteps` setting off the host keeps none, and the steps go into the text as a
// numbered list with each command fenced, so nothing the agent wrote is lost. `bots.items.set`
// takes both through one call each (forkSetItemSteps, forkSetItemAdvice), as
// bots-items-write-methods.ts sits at max-lines (v1.4.313 merge).
import { parseBotItemSteps, type BotItemStepInput } from '../../../../shared/bots/bot-item-steps'
import { botItemStepsMarkdown } from '../../../../shared/bots/bot-item-steps-text'
import {
  readForkBotOwnerSteps,
  type ForkBotOwnerStepsSettings
} from '../../../../shared/fork/bot-owner-steps'
import { BotItemError } from '../../../bots/items/bot-item-error'
import {
  BOT_ITEM_COMMAND_TIP,
  botItemCommentHoldsCommands
} from '../../../../shared/bots/bot-item-command-advice'
import type { OrcaRuntimeService } from '../../orca-runtime'

export type ResolvedItemSteps = { steps?: BotItemStepInput[]; markdown?: string }

export function resolveItemSteps(runtime: OrcaRuntimeService, value: unknown): ResolvedItemSteps {
  if (value === undefined) {
    return {}
  }
  const parsed = parseBotItemSteps(value)
  if (!parsed.ok) {
    throw new BotItemError('invalid_argument', `${parsed.error} Nothing was posted.`)
  }
  if (
    readForkBotOwnerSteps(
      runtime.parts.host.requireStore().getSettings() as ForkBotOwnerStepsSettings
    )
  ) {
    return { steps: parsed.steps }
  }
  return parsed.steps.length > 0 ? { markdown: botItemStepsMarkdown(parsed.steps) } : {}
}

/** `text` followed by the fallback list, when there is one. */
export function withStepsMarkdown(
  text: string | undefined,
  markdown: string | undefined
): string | undefined {
  return markdown ? [text?.trim(), markdown].filter(Boolean).join('\n\n') : text
}

/** `bots.items.set`: the steps the host keeps, and the comment or ask carrying the fallback list. */
export function forkSetItemSteps<A extends { context?: string }>(
  runtime: OrcaRuntimeService,
  value: unknown,
  text: { comment?: string; ask?: A }
): { steps?: BotItemStepInput[]; comment?: string; ask?: A } {
  const resolved = resolveItemSteps(runtime, value)
  let { comment, ask } = text
  if (resolved.markdown) {
    if (ask) {
      ask = { ...ask, context: withStepsMarkdown(ask.context, resolved.markdown) }
    } else {
      comment = withStepsMarkdown(comment, resolved.markdown)
    }
  }
  return { steps: resolved.steps, comment, ask }
}

/** Upstream's ask advice, else a tip naming --steps-file for commands in prose outside steps and
 *  fenced blocks. */
export function forkSetItemAdvice<T>(
  asking: boolean,
  advice: T | null,
  input: { steps: unknown; comment?: string; ask?: { context?: string } }
): T | { codes: string[]; tip: string } | null {
  if (advice || !asking || input.steps) {
    return advice
  }
  return botItemCommentHoldsCommands(input.ask?.context ?? input.comment ?? '')
    ? { codes: ['commands_in_prose'], tip: BOT_ITEM_COMMAND_TIP }
    : null
}
