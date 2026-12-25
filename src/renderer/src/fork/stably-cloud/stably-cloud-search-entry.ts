// Hosted cloud services (BAD-896, BAD-1887): the Settings search entry of its card, appended to the Remote
// servers section. The title matches ForkStablyCloudSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '@/components/settings/search/settings-search-keywords'

export function stablyCloudSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('fork.stablyCloud.title', 'Cloud services'),
    description: t(
      'fork.settingsPane.search.stablyCloud',
      'Who hosts sign-in, the phone relay, push, connectors, share links and the feeds: Orca, Blackfish or none.'
    ),
    keywords: searchKeywords(
      [
        ['fork.stablyCloud.keyword.cloud', 'cloud'],
        ['fork.stablyCloud.keyword.signIn', 'sign in'],
        ['fork.stablyCloud.keyword.relay', 'relay'],
        ['fork.stablyCloud.keyword.push', 'push'],
        ['fork.stablyCloud.keyword.connector', 'connector'],
        ['fork.stablyCloud.keyword.share', 'share'],
        ['fork.stablyCloud.keyword.offline', 'offline'],
        ['fork.stablyCloud.keyword.privacy', 'privacy'],
        ['fork.stablyCloud.keyword.provider', 'provider'],
        [
          'fork.stablyCloud.keyword.blackfish',
          'Blackfish',
          {
            englishOnly: true
          }
        ],
        [
          'fork.stablyCloud.keyword.forkCloudProvider',
          'forkCloudProvider',
          {
            englishOnly: true
          }
        ],
        [
          'fork.stablyCloud.keyword.forkStablyCloudEnabled',
          'forkStablyCloudEnabled',
          { englishOnly: true }
        ]
      ],
      t
    )
  }
}
