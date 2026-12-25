// The owner's deputy (BAD-1505): the Settings search entry of its card. The title matches the card.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '@/components/settings/search/settings-search-keywords'

export function deputySearchEntry(t: Translate): SettingsSearchEntry {
  return {
    title: t('fork.deputy.title', 'Deputy'),
    description: t(
      'fork.settingsPane.search.deputy',
      'Let one bot manage every automation and create bots for you, here and on paired servers.'
    ),
    keywords: searchKeywords(
      [
        ['fork.deputy.keyword.deputy', 'deputy'],
        ['fork.deputy.keyword.automation', 'automation'],
        ['fork.deputy.keyword.createBot', 'create bot'],
        ['fork.deputy.keyword.assistant', 'assistant'],
        [
          'fork.deputy.keyword.forkDeputyGrant',
          'forkDeputyGrant',
          {
            englishOnly: true
          }
        ]
      ],
      t
    )
  }
}
