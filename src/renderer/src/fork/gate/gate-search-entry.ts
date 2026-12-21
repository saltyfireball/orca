// BAD-2016: the Settings search entry of the build slots card, kept out of the pane catalog so
// that shared file stays under its line budget. The title matches ForkGateSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

/** Search keywords: setting keys and plain English terms, the same in every language. */
function words(...terms: string[]): string[] {
  return terms
}

export function gateSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('fork.gate.setting.title', 'Build slots'),
    description: t(
      'fork.settingsPane.search.gate',
      'How many builds and test suites agents run at once through orca gate run.'
    ),
    keywords: words('gate', 'build', 'test', 'slots', 'parallel', 'cpu', 'forkGateSlots')
  }
}
