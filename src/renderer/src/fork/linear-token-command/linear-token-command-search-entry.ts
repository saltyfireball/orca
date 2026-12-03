// Linear from a token command (BAD-1387): the Settings search entry of its card, appended to the
// Remote servers section. The title matches ForkLinearTokenCommandSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function linearTokenCommandSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('fork.linearTokenCommand.title', 'Linear from a command'),
    description: t(
      'fork.settingsPane.search.linearTokenCommand',
      'Use Linear on this computer or a paired server with no saved Linear key and no Orca Cloud sign-in, from a command that prints an API key.'
    ),
    keywords: [
      'linear',
      'api key',
      'token',
      'command',
      'secret',
      'server',
      'host',
      'forkLinearTokenCommand'
    ]
  }
}
