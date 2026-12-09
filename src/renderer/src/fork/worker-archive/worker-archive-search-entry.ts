// Worker archive (BAD-669): the Settings search entry of the card, kept out of the pane catalog so
// that shared file stays under its line budget. The title matches ForkWorkerArchiveSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywordTranslator } from '@/components/settings/search/settings-search-keywords'

export function workerArchiveSearchEntry(t: Translate = translate): SettingsSearchEntry {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return {
    title: t('fork.workerArchive.title', 'Finished worker workspaces'),
    description: t(
      'fork.settingsPane.search.workerArchive',
      'Archive the workspaces of finished workers and stop their idle terminals.'
    ),
    keywords: [
      ...translateSearchKeyword('fork.workerArchive.keyword.orchestration', 'orchestration'),
      ...translateSearchKeyword('fork.workerArchive.keyword.workers', 'workers'),
      ...translateSearchKeyword('fork.workerArchive.keyword.workspace', 'workspace'),
      ...translateSearchKeyword('fork.workerArchive.keyword.archive', 'archive'),
      ...translateSearchKeyword('fork.workerArchive.keyword.remove', 'remove'),
      ...translateSearchKeyword('fork.workerArchive.keyword.terminal', 'terminal'),
      ...translateSearchKeyword(
        'fork.workerArchive.keyword.forkWorkerArchive',
        'forkWorkerArchive',
        { englishOnly: true }
      ),
      ...translateSearchKeyword(
        'fork.workerArchive.keyword.forkWorkerArchiveDelayMinutes',
        'forkWorkerArchiveDelayMinutes',
        { englishOnly: true }
      ),
      ...translateSearchKeyword(
        'fork.workerArchive.keyword.forkWorkerTerminalStopMinutes',
        'forkWorkerTerminalStopMinutes',
        { englishOnly: true }
      )
    ]
  }
}
