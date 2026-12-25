// Worker archive (BAD-669): the Settings search entry of the card, kept out of the pane catalog so
// that shared file stays under its line budget. The title matches ForkWorkerArchiveSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '@/components/settings/search/settings-search-keywords'

export function workerArchiveSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('fork.workerArchive.title', 'Finished worker workspaces'),
    description: t(
      'fork.settingsPane.search.workerArchive',
      'Archive the workspaces of finished workers and stop their idle terminals.'
    ),
    keywords: searchKeywords(
      [
        ['fork.workerArchive.keyword.orchestration', 'orchestration'],
        ['fork.workerArchive.keyword.workers', 'workers'],
        ['fork.workerArchive.keyword.workspace', 'workspace'],
        ['fork.workerArchive.keyword.archive', 'archive'],
        ['fork.workerArchive.keyword.remove', 'remove'],
        ['fork.workerArchive.keyword.terminal', 'terminal'],
        [
          'fork.workerArchive.keyword.forkWorkerArchive',
          'forkWorkerArchive',
          { englishOnly: true }
        ],
        [
          'fork.workerArchive.keyword.forkWorkerArchiveDelayMinutes',
          'forkWorkerArchiveDelayMinutes',
          { englishOnly: true }
        ],
        [
          'fork.workerArchive.keyword.forkWorkerTerminalStopMinutes',
          'forkWorkerTerminalStopMinutes',
          { englishOnly: true }
        ]
      ],
      t
    )
  }
}
