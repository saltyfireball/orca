// Settings search entry for the Batch start card (SLRM-2395). Kept here so the shared pane catalog
// stays under its line limit; the title matches the card's header.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywordTranslator } from '@/components/settings/search/settings-search-keywords'

export function forkBatchStartSearchEntry(t: Translate = translate): SettingsSearchEntry {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return {
    title: t('fork.batchStart.settingTitle', 'Batch start'),
    description: t(
      'fork.settingsPane.search.batchStart',
      'Send prompt after prompt from the new-workspace composer, one worktree and agent per model.'
    ),
    keywords: [
      ...translateSearchKeyword('fork.batchStart.keyword.batch', 'batch'),
      ...translateSearchKeyword('fork.batchStart.keyword.prompt', 'prompt'),
      ...translateSearchKeyword('fork.batchStart.keyword.keepOpen', 'keep open'),
      ...translateSearchKeyword('fork.batchStart.keyword.models', 'models'),
      ...translateSearchKeyword('fork.batchStart.keyword.setUp', 'set up'),
      ...translateSearchKeyword('fork.batchStart.keyword.clone', 'clone'),
      ...translateSearchKeyword('fork.batchStart.keyword.forkBatchStart', 'forkBatchStart', {
        englishOnly: true
      })
    ]
  }
}
