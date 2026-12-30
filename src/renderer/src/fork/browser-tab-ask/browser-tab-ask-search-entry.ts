// BAD-2240: the Settings search entry of the browser tab question's card. The title matches the card.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '@/components/settings/search/settings-search-keywords'

export function browserTabAskSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('fork.browserTabAsk.title', 'Agents in your browser tabs'),
    description: t(
      'fork.settingsPane.search.browserTabAsk',
      'Ask before an agent uses a browser tab you opened or reads cookies, and take back what you allowed.'
    ),
    keywords: searchKeywords(
      [
        ['fork.browserTabAsk.keyword.browser', 'browser'],
        ['fork.browserTabAsk.keyword.tab', 'tab'],
        ['fork.browserTabAsk.keyword.cookies', 'cookies'],
        ['fork.browserTabAsk.keyword.allow', 'allow'],
        ['fork.browserTabAsk.keyword.site', 'site'],
        ['fork.browserTabAsk.keyword.forkBrowserTabAsk', 'forkBrowserTabAsk', { englishOnly: true }]
      ],
      t
    )
  }
}
