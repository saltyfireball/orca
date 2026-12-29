// BAD-1866 (FORK.md "The owner is told when the orchestration database was set aside"): once the
// new database's services start, each set-aside not yet told goes out once as an owner notice (the
// desktop's notification and the paired phones and desktops), and each one not dismissed stays a
// Decision inbox row (the app's inbox and `orca inbox list`) until the owner dismisses it.
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { orchestrationDbFile } from '../../runtime/orchestration/db/orchestration-db-file'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { ForkIdleRecoveryInboxItem } from '../../../shared/fork/idle-recovery-wire'
import {
  notifyForkInboxSourceChanged,
  registerForkInboxSource
} from '../idle-recovery/idle-recovery-sources'
import { readSetAsideRecords, setAsideText, updateSetAsideRecord } from './set-aside-record'

export const SET_ASIDE_ROW_PREFIX = 'orchestration-db:'

export type SetAsideNotify = (notice: { id: string; title: string; body: string }) => void

export function setAsideInboxItems(dbPath: string): ForkIdleRecoveryInboxItem[] {
  return readSetAsideRecords(dbPath)
    .filter((record) => !record.dismissed)
    .map((record) => {
      const text = setAsideText(record)
      return {
        chatId: `${SET_ASIDE_ROW_PREFIX}${record.id}`,
        kind: 'chat',
        agent: '',
        title: text.title,
        workspace: '',
        worktreeId: null,
        verdict: 'stalled',
        question: '',
        reason: text.body,
        since: record.at,
        wakes: 0,
        wakeAt: null,
        paused: false,
        source: 'orchestration-db'
      }
    })
}

/** Tells each set-aside once and lists every one not dismissed in the Decision inbox. */
export function installSetAsideNotice(dbPath: string, notify: SetAsideNotify): void {
  for (const record of readSetAsideRecords(dbPath)) {
    if (record.noticed || record.dismissed) {
      continue
    }
    try {
      notify({ id: `orchestration-db-set-aside:${record.id}`, ...setAsideText(record) })
      updateSetAsideRecord(dbPath, record.id, { noticed: true })
    } catch (error) {
      console.warn('[fork] could not tell the orchestration database set-aside', error)
    }
  }
  registerForkInboxSource({
    id: 'orchestration-db',
    items: async () => setAsideInboxItems(dbPath),
    answer: async () => null,
    dismiss: async (chatId) => {
      if (!chatId.startsWith(SET_ASIDE_ROW_PREFIX)) {
        return false
      }
      return updateSetAsideRecord(dbPath, chatId.slice(SET_ASIDE_ROW_PREFIX.length), {
        dismissed: true
      })
    }
  })
  notifyForkInboxSourceChanged()
}

export function installForkSetAsideNotice(runtime: OrcaRuntimeService): void {
  if (!hasAppEnvironment()) {
    return
  }
  installSetAsideNotice(orchestrationDbFile(getAppEnvironment().getPath('userData')), (notice) =>
    runtime.parts.events.mobileNotifications.dispatchOwnerNotice(
      notice,
      runtime.parts.host.requireStore().getSettings().notifications
    )
  )
}
