// Best of N (SLRM-2393): the Settings search entry of the Best of N card, kept out of the pane
// catalog so that shared file stays under its line budget. The title matches ForkBestOfSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywordTranslator } from '@/components/settings/search/settings-search-keywords'

export function bestOfSearchEntry(t: Translate = translate): SettingsSearchEntry {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return {
    title: t('fork.bestOf.settings.title', 'Best of N'),
    description: t(
      'fork.settingsPane.search.bestOf',
      'Send one task to several agents, compare their attempts and keep one.'
    ),
    keywords: [
      ...translateSearchKeyword('fork.bestOf.keyword.bestOf', 'best of'),
      ...translateSearchKeyword('fork.bestOf.keyword.attempts', 'attempts'),
      ...translateSearchKeyword('fork.bestOf.keyword.compare', 'compare'),
      ...translateSearchKeyword('fork.bestOf.keyword.pick', 'pick'),
      ...translateSearchKeyword('fork.bestOf.keyword.winner', 'winner'),
      ...translateSearchKeyword('fork.bestOf.keyword.forkBestOf', 'forkBestOf', {
        englishOnly: true
      }),
      ...translateSearchKeyword(
        'fork.bestOf.keyword.forkBestOfLoserAction',
        'forkBestOfLoserAction',
        { englishOnly: true }
      )
    ]
  }
}
