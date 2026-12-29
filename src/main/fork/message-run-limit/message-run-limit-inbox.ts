// BAD-2206: one Decision inbox row per automation whose group messages passed the hourly limit, read
// from its run history. Dismiss takes it off, and skips within the next hour do not bring it back.
import { join } from 'node:path'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { ForkIdleRecoveryInboxItem } from '../../../shared/fork/idle-recovery-wire'
import {
  registerForkInboxSource,
  type ForkInboxSource
} from '../idle-recovery/idle-recovery-sources'
import { readDismissedRows, saveDismissedRows } from '../own-pr-loop/own-pr-loop-inbox'
import { isMessageLimitSkip, MESSAGE_LIMIT_WINDOW_MS } from './message-run-limit'

const ROW_PREFIX = 'message-limit:'
const DISMISSED_FILE = 'fork-message-limit-dismissed.json'
const LISTED_MS = 24 * 60 * 60_000

type InboxStore = {
  listAutomations?(): readonly Pick<Automation, 'id' | 'name'>[]
  listAutomationRuns?(automationId: string): readonly AutomationRun[]
}

const lastAt = (run: AutomationRun): number => Math.max(run.createdAt, run.lastOccurrenceAt ?? 0)

export function messageLimitInbox(
  store: () => InboxStore | null,
  userDataPath: string,
  now: () => number = Date.now
): ForkInboxSource {
  const path = join(userDataPath, DISMISSED_FILE)
  const loaded = readDismissedRows(path)
  const skipsOf = (automationId: string, dismissedAt: number | undefined): AutomationRun[] => {
    const after = Math.max(
      now() - LISTED_MS,
      dismissedAt === undefined ? 0 : dismissedAt + MESSAGE_LIMIT_WINDOW_MS
    )
    return (store()?.listAutomationRuns?.(automationId) ?? [])
      .filter((run) => isMessageLimitSkip(run) && lastAt(run) > after)
      .toSorted((a, b) => a.createdAt - b.createdAt)
  }
  return {
    id: 'message-limit',
    items: async () => {
      const dismissed = await loaded
      return (store()?.listAutomations?.() ?? []).flatMap(({ id, name }) => {
        const skips = skipsOf(id, dismissed[id])
        const last = skips.at(-1)
        if (!last) {
          return []
        }
        const count = skips.reduce((sum, run) => sum + (run.occurrenceCount ?? 1), 0)
        return [
          {
            chatId: `${ROW_PREFIX}${id}`,
            kind: 'chat',
            agent: name,
            title: `${name}: group messages past its hourly limit`,
            workspace: '',
            worktreeId: null,
            verdict: 'waiting_user',
            question: [
              `${count === 1 ? 'One message' : `${count} messages`} started nothing. The latest:`,
              last.error ?? '',
              '',
              `The automation stays on and takes messages again as the hour passes. Its run history lists what was skipped. For another limit: orca guards automation-cap ${id} --messages-per-hour <number>, 0 for none. A rule that names its senders is not limited.`
            ].join('\n'),
            reason: '',
            since: skips[0]!.createdAt,
            wakes: 0,
            wakeAt: null,
            paused: false,
            source: 'message-limit'
          } satisfies ForkIdleRecoveryInboxItem
        ]
      })
    },
    answer: async () => null,
    dismiss: async (chatId) => {
      const id = chatId.slice(ROW_PREFIX.length)
      const dismissed = await loaded
      if (!chatId.startsWith(ROW_PREFIX) || skipsOf(id, dismissed[id]).length === 0) {
        return false
      }
      dismissed[id] = now()
      await saveDismissedRows(path, dismissed)
      return true
    }
  }
}

/** Lists this host's limited automations in the Decision inbox. */
export function installMessageLimitInbox(
  store: () => InboxStore | null,
  userDataPath: string
): void {
  registerForkInboxSource(messageLimitInbox(store, userDataPath))
}
