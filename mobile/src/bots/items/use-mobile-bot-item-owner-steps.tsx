// Fork BAD-762: where an item's open owner steps are drawn on the phone. With a loaded ask they sit in
// its card (the page shows a slim steps line at its top), otherwise above the Activity. Kept out of
// MobileBotItemPage so that file stays under its line limit.
import type { ReactNode } from 'react'
import { botItemStepsPlace } from '../../../../src/shared/bots/bot-item-steps'
import type { BotItem, BotItemEvent } from '../../../../src/shared/bots/items/bot-items'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { MobileBotItemStepsPanel } from './MobileBotItemSteps'
import { MobileBotItemStepsLine } from './MobileBotItemStepsLine'
import { useMobileBotItemStepsScroll } from './use-mobile-bot-item-steps-scroll'

export function useMobileBotItemOwnerSteps({
  client,
  item,
  events,
  online,
  hostName,
  showToast,
  center
}: {
  client: RpcClient | null
  item: BotItem | null
  events: readonly BotItemEvent[]
  /** Whether the host answers: the steps can be ticked only then. */
  online: boolean
  hostName: string
  showToast: (message: string) => void
  /** The page's scroll to a span measured in the window (the item follow's `center`). */
  center: (y: number, height: number, animated: boolean) => void
}): { line: ReactNode; above: ReactNode; inAsk: ReactNode } {
  const place =
    item && item.status !== 'done' && item.status !== 'canceled'
      ? botItemStepsPlace(item, events)
      : 'none'
  const scroll = useMobileBotItemStepsScroll({
    center,
    inAskSet: place === 'ask' ? (item?.steps?.eventId ?? null) : null,
    ready: events.length > 0
  })
  const panel = item ? (
    <MobileBotItemStepsPanel
      client={client}
      item={item}
      online={online}
      hostName={hostName}
      showToast={showToast}
      currentRef={scroll.currentStep}
    />
  ) : null
  return {
    line:
      place === 'ask' && item?.steps ? (
        <MobileBotItemStepsLine view={item.steps} onPress={() => scroll.reveal(true)} />
      ) : null,
    above: place === 'above' ? panel : null,
    inAsk: place === 'ask' ? panel : null
  }
}

/** The same, positionally, for MobileBotItemPage.tsx at the 400-line limit (BAD-1640): steps are
 *  ticked only while the host answers and the item's read did not fail. `afterBack` draws the slim
 *  line under the page's back row, `beforeLinks` the panel above the item's links. */
export function useOwnerStepsOf(
  client: RpcClient | null,
  view: { item: BotItem | null; events: readonly BotItemEvent[]; failed: boolean },
  online: boolean,
  hostName: string,
  showToast: (message: string) => void,
  center: (y: number, height: number, animated: boolean) => void
): {
  afterBack: (back: ReactNode) => ReactNode
  beforeLinks: (links: ReactNode) => ReactNode
  inAsk: ReactNode
} {
  const steps = useMobileBotItemOwnerSteps({
    client,
    item: view.item,
    events: view.events,
    online: online && !view.failed,
    hostName,
    showToast,
    center
  })
  return {
    afterBack: (back) => (
      <>
        {back}
        {steps.line}
      </>
    ),
    beforeLinks: (links) => (
      <>
        {steps.above}
        {links}
      </>
    ),
    inAsk: steps.inAsk
  }
}
