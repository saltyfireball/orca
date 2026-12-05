// BAD-1471 (FORK.md "Where work happens"): an Items row's second line names where its work runs: each
// worker with its computer and state, opening it on a click, as the item's Links section does.
import { useMemo } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { WorkerStateIcon, botChatTreeWorkerOpen } from '@/components/bots/BotChatTreeWorkerRow'
import { useBotComputerLabel } from '@/components/bots/use-bot-host-label'
import { useForkServerWorkerLinks } from '@/fork/bot-server-worker/use-fork-server-worker-links'
import type { Bot } from '../../../../shared/bot-types'
import { formatBotItemNumber, type BotItem } from '../../../../shared/bots/bot-items'
import type { BotChatTreeWorker } from '../../../../shared/bots/bot-chat-tree'
import { botItemWorkerRow } from '../../../../shared/bots/bot-item-link-rows'
import { FORK_ITEM_WORK_PLACES_SHOWN, forkItemWorkPlaces } from '../../../../shared/fork/work-place'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

/** The class an Items row's second line takes, so a work line sits where a chat line would. */
export const FORK_ITEM_SECOND_LINE = 'block truncate text-xs leading-4 text-muted-foreground'

function stateWord(t: Translate, worker: BotChatTreeWorker): string {
  switch (worker.state) {
    case 'running':
      return t('fork.workPlace.state.working', 'working')
    case 'needs-you':
      return t('fork.workPlace.state.needsYou', 'needs you')
    case 'asking-bot':
      return t('fork.workPlace.state.asking', 'asking')
    case 'unreachable':
      return t('fork.workPlace.state.outOfContact', 'out of contact')
    case 'done':
      return t('fork.workPlace.state.finished', 'finished')
    case 'failed':
      return t('fork.workPlace.state.failed', 'failed')
  }
}

function WorkPlace({ bot, worker }: { bot: Bot; worker: BotChatTreeWorker }): React.JSX.Element {
  const t = useTranslate()
  // A worker with no host of its own runs on its bot's computer.
  const computer = useBotComputerLabel((worker.hostId ?? bot.hostId) as ExecutionHostId)
  const where = computer ?? t('fork.workPlace.thisComputer', 'this computer')
  const state = stateWord(t, worker)
  const open = botChatTreeWorkerOpen(bot, worker)
  const words = t('fork.workPlace.worker', '{{title}} on {{where}}, {{state}}', {
    title: worker.title,
    where,
    state
  })
  return (
    <button
      type="button"
      data-fork-work-place={worker.dispatchId ?? worker.key}
      disabled={!open}
      title={words}
      aria-label={t('fork.workPlace.open', 'Open {{words}}', { words })}
      onClick={(event) => {
        event.stopPropagation()
        open?.()
      }}
      className={cn(
        'inline-flex min-w-0 items-center gap-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
        open && 'cursor-pointer hover:text-foreground'
      )}
    >
      <span className="flex size-3 shrink-0 items-center justify-center">
        <WorkerStateIcon state={worker.state} />
      </span>
      {/* The title gives way last: the computer and state shrink first. */}
      <span className="min-w-[4rem] truncate text-foreground/80">{worker.title}</span>
      <span className="min-w-0 shrink-[4] truncate">
        {t('fork.workPlace.onState', '· {{where}} · {{state}}', { where, state })}
      </span>
    </button>
  )
}

/** The row's second line: its chat (when the list names one), then its workers; null when the item
 *  names no place its work runs. */
export function ForkItemWorkLine({
  bot,
  item,
  place
}: {
  bot: Bot
  item: BotItem
  place: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  // A worker on a paired server reads live from that server, as the item's own view does; which
  // workers the line names stays the item's own read, so the row is as tall as its list measured.
  const links = useForkServerWorkerLinks(bot, item.links)
  const workers = useMemo(() => {
    const live = new Map(links.map((link) => [link.ref, link]))
    return forkItemWorkPlaces(item).map((link) => {
      const read = live.get(link.ref)
      return botItemWorkerRow(read?.kind === 'dispatch' ? read : link)
    })
  }, [item, links])
  if (workers.length === 0) {
    return null
  }
  const more = workers.length - FORK_ITEM_WORK_PLACES_SHOWN
  return (
    <span
      data-fork-item-work={item.number}
      className={cn(FORK_ITEM_SECOND_LINE, 'flex min-w-0 items-center gap-2')}
    >
      {/* As wide as the row's number, so the line starts under its title. */}
      <span
        aria-hidden
        className="invisible -mr-2 min-w-[calc(var(--bot-item-number-chars,3)*1ch+0.375rem)] shrink-0 text-[13px] leading-4"
      >
        {formatBotItemNumber(item.number)}
      </span>
      {place ? <span className="shrink-0 truncate">{place}</span> : null}
      {workers.slice(0, FORK_ITEM_WORK_PLACES_SHOWN).map((worker) => (
        <WorkPlace key={worker.key} bot={bot} worker={worker} />
      ))}
      {more > 0 ? (
        <span
          className="shrink-0"
          title={t('fork.workPlace.moreTip', 'The item lists every worker')}
        >
          {t('fork.workPlace.more', '+{{count}} more', { count: more })}
        </span>
      ) : null}
    </span>
  )
}
