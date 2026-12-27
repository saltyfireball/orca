// An owner step event's sentence in an item's Activity (BAD-747, FORK.md "Owner steps"): the steps
// a bot set, each tick, and the last one. Drawn by BotItemEventCard.tsx's EventBody.
import type React from 'react'
import type { Translate } from '@/i18n/use-translate'
import type { BotItem, BotItemEvent } from '../../../../shared/bots/items/bot-items'

export function ForkStepEventText({
  by,
  event,
  item,
  t
}: {
  by: React.JSX.Element
  event: BotItemEvent
  /** Which steps set is the item's current one. */
  item: BotItem
  t: Translate
}): React.JSX.Element | null {
  const { data } = event
  if (event.kind === 'steps') {
    const count = Array.isArray(data.steps) ? data.steps.length : 0
    // An older set shows as replaced: its commands are no longer live, so none is shown.
    return event.id === item.steps?.eventId ? (
      <>
        {by} {t('fork.botItems.activity.steps', 'set {{count}} steps for you', { count })}
      </>
    ) : (
      <span className="opacity-70">
        {by}{' '}
        {t('fork.botItems.activity.stepsReplaced', 'set {{count}} steps for you (replaced)', {
          count
        })}
      </span>
    )
  }
  if (event.kind === 'step') {
    const number = typeof data.index === 'number' ? data.index + 1 : 0
    return (
      <>
        {by}{' '}
        {data.state === 'failed'
          ? t('fork.botItems.activity.stepFailed', 'said step {{n}} did not work', { n: number })
          : data.state === 'done'
            ? t('fork.botItems.activity.stepDone', 'ticked step {{n}}', { n: number })
            : t('fork.botItems.activity.stepUndone', 'unticked step {{n}}', { n: number })}
      </>
    )
  }
  return (
    <>
      {by} {t('fork.botItems.activity.stepsDone', 'ticked every step')}
    </>
  )
}
