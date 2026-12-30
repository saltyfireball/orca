// Computer use and Orca's own windows (BAD-1376): the Settings search entry of its card, kept out of
// the pane catalog so that shared file stays under its line budget. The title matches the card.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { bestOfSearchEntry } from '../best-of/best-of-search-entry'
import { browserTabAskSearchEntry } from '../browser-tab-ask/browser-tab-ask-search-entry'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '@/components/settings/search/settings-search-keywords'

export function computerOwnWindowSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('fork.computerOwnWindow.title', 'Computer use in Orca windows'),
    description: t(
      'fork.settingsPane.search.computerOwnWindow',
      "Let `orca computer` click and type in Orca's own windows. Off: agents can look at them but not act."
    ),
    keywords: searchKeywords(
      [
        ['fork.computerOwnWindow.keyword.computerUse', 'computer use'],
        ['fork.computerOwnWindow.keyword.desktop', 'desktop'],
        ['fork.computerOwnWindow.keyword.click', 'click'],
        ['fork.computerOwnWindow.keyword.type', 'type'],
        ['fork.computerOwnWindow.keyword.approval', 'approval'],
        [
          'fork.computerOwnWindow.keyword.forkComputerUseAllowOrcaWindows',
          'forkComputerUseAllowOrcaWindows',
          { englishOnly: true }
        ]
      ],
      t
    )
  }
}

/** The last entries of the Agents and workers section, in card order. */
export function agentsTailSearchEntries(t: Translate = translate): SettingsSearchEntry[] {
  return [bestOfSearchEntry(t), computerOwnWindowSearchEntry(t), browserTabAskSearchEntry(t)]
}
