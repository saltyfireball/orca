// The owner's deputy (BAD-1505): the Settings search entry of its card. The title matches the card.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywordTranslator } from '@/components/settings/search/settings-search-keywords'

export function deputySearchEntry(t: Translate): SettingsSearchEntry {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return {
    title: t('fork.deputy.title', 'Deputy'),
    description: t(
      'fork.settingsPane.search.deputy',
      'Let one bot manage every automation and create bots for you, here and on paired servers.'
    ),
    keywords: [
      ...translateSearchKeyword('fork.deputy.keyword.deputy', 'deputy'),
      ...translateSearchKeyword('fork.deputy.keyword.automation', 'automation'),
      ...translateSearchKeyword('fork.deputy.keyword.createBot', 'create bot'),
      ...translateSearchKeyword('fork.deputy.keyword.assistant', 'assistant'),
      ...translateSearchKeyword('fork.deputy.keyword.forkDeputyGrant', 'forkDeputyGrant', {
        englishOnly: true
      })
    ]
  }
}
