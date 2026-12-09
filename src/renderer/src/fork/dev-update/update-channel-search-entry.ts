// Update channel (BAD-905): the Settings search entry of its card, in the About section. The title
// matches ForkUpdateChannelSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywordTranslator } from '@/components/settings/search/settings-search-keywords'

export function updateChannelSearchEntry(t: Translate = translate): SettingsSearchEntry {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return {
    title: t('fork.updateChannel.title', 'Update channel'),
    description: t(
      'fork.settingsPane.search.updateChannel',
      'Follow releases, or also take the newest dev build.'
    ),
    keywords: [
      ...translateSearchKeyword('fork.updateChannel.keyword.about', 'about'),
      ...translateSearchKeyword('fork.updateChannel.keyword.update', 'update'),
      ...translateSearchKeyword('fork.updateChannel.keyword.updates', 'updates'),
      ...translateSearchKeyword('fork.updateChannel.keyword.release', 'release'),
      ...translateSearchKeyword('fork.updateChannel.keyword.dev', 'dev'),
      ...translateSearchKeyword('fork.updateChannel.keyword.channel', 'channel'),
      ...translateSearchKeyword(
        'fork.updateChannel.keyword.forkUpdateChannel',
        'forkUpdateChannel',
        { englishOnly: true }
      )
    ]
  }
}
