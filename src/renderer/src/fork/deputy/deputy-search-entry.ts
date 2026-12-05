// The owner's deputy (BAD-1505): the Settings search entry of its card. The title matches the card.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import type { Translate } from '@/i18n/use-translate'

export function deputySearchEntry(t: Translate): SettingsSearchEntry {
  return {
    title: t('fork.deputy.title', 'Deputy'),
    description: t(
      'fork.settingsPane.search.deputy',
      'Let one bot manage every automation and create bots for you, here and on paired servers.'
    ),
    keywords: ['deputy', 'automation', 'create bot', 'assistant', 'forkDeputyGrant']
  }
}
