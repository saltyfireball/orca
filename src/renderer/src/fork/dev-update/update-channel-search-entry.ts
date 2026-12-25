// Update channel (BAD-905): the Settings search entry of its card, in the About section. The title
// matches ForkUpdateChannelSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '@/components/settings/search/settings-search-keywords'

export function updateChannelSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('fork.updateChannel.title', 'Update channel'),
    description: t(
      'fork.settingsPane.search.updateChannel',
      'Follow releases, or also take the newest dev build.'
    ),
    keywords: searchKeywords(
      [
        ['fork.updateChannel.keyword.about', 'about'],
        ['fork.updateChannel.keyword.update', 'update'],
        ['fork.updateChannel.keyword.updates', 'updates'],
        ['fork.updateChannel.keyword.release', 'release'],
        ['fork.updateChannel.keyword.dev', 'dev'],
        ['fork.updateChannel.keyword.channel', 'channel'],
        ['fork.updateChannel.keyword.forkUpdateChannel', 'forkUpdateChannel', { englishOnly: true }]
      ],
      t
    )
  }
}
