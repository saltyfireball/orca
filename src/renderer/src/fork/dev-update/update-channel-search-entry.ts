// Update channel (BAD-905): the Settings search entry of its card, in the About section. The title
// matches ForkUpdateChannelSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function updateChannelSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('fork.updateChannel.title', 'Update channel'),
    description: t(
      'fork.settingsPane.search.updateChannel',
      'Follow releases, or also take the newest dev build.'
    ),
    keywords: ['about', 'update', 'updates', 'release', 'dev', 'channel', 'forkUpdateChannel']
  }
}
