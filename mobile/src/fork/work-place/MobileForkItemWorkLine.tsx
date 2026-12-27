// BAD-1471 (FORK.md "Where work happens"): a phone Items row's line naming where its work runs, as the
// desktop's: the first worker (live first) with its computer and state, `+N more` for the rest, and a tap
// opens that worker as the item's Links do.
import { Pressable, Text, View } from 'react-native'
import { CircleX } from 'lucide-react-native'
import type { BotItem } from '../../../../src/shared/bots/items/bot-items'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/chat-tree/bot-chat-tree'
import { botItemWorkerRow } from '../../../../src/shared/bots/items/bot-item-link-rows'
import {
  FORK_ITEM_WORK_PLACES_SHOWN,
  forkItemWorkComputer,
  forkItemWorkPlaces,
  forkWorkerStateWord
} from '../../../../src/shared/fork/work-place'
import { AGENT_FAILURE_COLOR, AgentStateDot } from '../../agents/presentation/AgentStateDot'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { feedback, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

/** Where an Items row's work runs, and how its worker opens. */
export type MobileForkItemWork = {
  /** The bot's own computer, for a worker whose host named none. */
  computer: string
  onOpenWorker: (worker: BotChatTreeWorker) => void
}

/** A group's Items row: its work opens as the group's item page opens a worker, while the list shows. */
export function forkGroupItemWork(
  computer: string,
  openWorker: (worker: BotChatTreeWorker, current: () => boolean) => void,
  showing: { current: { visible: boolean; item: string | null } }
): MobileForkItemWork {
  return {
    computer,
    onOpenWorker: (worker) =>
      openWorker(worker, () => showing.current.visible && showing.current.item === null)
  }
}

function StateMark({ state }: { state: BotChatTreeWorker['state'] }) {
  switch (state) {
    case 'running':
    case 'asking-bot':
      return <AgentStateDot state="working" decorative />
    case 'unreachable':
      return <AgentStateDot state="unverifiable" decorative />
    case 'needs-you':
      return <AgentStateDot state="permission" decorative />
    case 'done':
      return <AgentStateDot state="done" decorative />
    case 'failed':
      return <CircleX size={11} color={AGENT_FAILURE_COLOR} />
  }
}

/** The row's work line; null when the item names no place its work runs. */
export function MobileForkItemWorkLine({
  item,
  work
}: {
  item: Pick<BotItem, 'number' | 'status' | 'links'>
  work: MobileForkItemWork
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const places = forkItemWorkPlaces(item)
  const first = places[0]
  if (!first) {
    return null
  }
  const worker = botItemWorkerRow(first)
  const where = forkItemWorkComputer(first, work.computer)
  const state = forkWorkerStateWord(worker.state, t)
  const more = places.length - FORK_ITEM_WORK_PLACES_SHOWN
  const words = t('fork.workPlace.worker', '{{title}} on {{where}}, {{state}}', {
    title: worker.title,
    where,
    state
  })
  const opens = worker.neverStarted !== true
  return (
    <View style={styles.line} testID={`fork-item-work-${item.number}`}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('fork.workPlace.open', 'Open {{words}}', { words })}
        disabled={!opens}
        hitSlop={6}
        onPress={opens ? () => work.onOpenWorker(worker) : undefined}
        style={({ pressed }) => [styles.place, pressed && styles.pressed]}
      >
        <StateMark state={worker.state} />
        <Text style={styles.title} numberOfLines={1}>
          {worker.title}
        </Text>
        <Text style={styles.where} numberOfLines={1}>
          {` · ${where} · ${state}`}
        </Text>
      </Pressable>
      {more > 0 ? (
        <Text style={styles.more}>
          {t('fork.workPlace.more', '+{{count}} more', { count: more })}
        </Text>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minWidth: 0 },
  place: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    flexShrink: 1,
    minWidth: 0
  },
  // The worker's title gives way: its computer and state stay whole on a phone's narrow row.
  title: { ...type.rowSubtitle, flexShrink: 1, minWidth: 48, color: colors.textPrimary },
  where: { ...type.rowSubtitle, flexShrink: 0, color: colors.textSecondary },
  more: { ...type.rowSubtitle, flexShrink: 0, color: colors.textMuted },
  pressed: { opacity: feedback.pressedOpacity }
}))
