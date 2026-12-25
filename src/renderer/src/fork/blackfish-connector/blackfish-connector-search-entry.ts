// Blackfish connector key (BAD-1889): the Settings search entry of its card, in the Remote servers
// section. The title matches ForkBlackfishConnectorSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '@/components/settings/search/settings-search-keywords'

export function blackfishConnectorSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('fork.blackfishConnector.title', 'Blackfish connector key'),
    description: t(
      'fork.settingsPane.search.blackfishConnector',
      "This host's key for the Blackfish connector, which brings GitHub, Linear and Slack events."
    ),
    keywords: searchKeywords(
      [
        ['fork.blackfishConnector.keyword.connector', 'connector'],
        ['fork.blackfishConnector.keyword.blackfish', 'blackfish'],
        ['fork.blackfishConnector.keyword.github', 'github'],
        ['fork.blackfishConnector.keyword.linear', 'linear'],
        ['fork.blackfishConnector.keyword.slack', 'slack'],
        [
          'fork.blackfishConnector.keyword.forkBlackfishConnectorHostKey',
          'forkBlackfishConnectorHostKey',
          { englishOnly: true }
        ]
      ],
      t
    )
  }
}
