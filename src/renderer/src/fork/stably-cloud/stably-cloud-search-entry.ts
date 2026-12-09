// Upstream cloud services (BAD-896): the Settings search entry of its card, appended to the Remote
// servers section. The title matches ForkStablyCloudSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywordTranslator } from '@/components/settings/search/settings-search-keywords'

export function stablyCloudSearchEntry(t: Translate = translate): SettingsSearchEntry {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return {
    title: t('fork.stablyCloud.title', "Upstream's cloud services"),
    description: t(
      'fork.settingsPane.search.stablyCloud',
      "One switch for sign-in, the phone relay, push, connectors, share links and upstream's feeds."
    ),
    keywords: [
      ...translateSearchKeyword('fork.stablyCloud.keyword.cloud', 'cloud'),
      ...translateSearchKeyword('fork.stablyCloud.keyword.signIn', 'sign in'),
      ...translateSearchKeyword('fork.stablyCloud.keyword.relay', 'relay'),
      ...translateSearchKeyword('fork.stablyCloud.keyword.push', 'push'),
      ...translateSearchKeyword('fork.stablyCloud.keyword.connector', 'connector'),
      ...translateSearchKeyword('fork.stablyCloud.keyword.share', 'share'),
      ...translateSearchKeyword('fork.stablyCloud.keyword.offline', 'offline'),
      ...translateSearchKeyword('fork.stablyCloud.keyword.privacy', 'privacy'),
      ...translateSearchKeyword(
        'fork.stablyCloud.keyword.forkStablyCloudEnabled',
        'forkStablyCloudEnabled',
        { englishOnly: true }
      )
    ]
  }
}
