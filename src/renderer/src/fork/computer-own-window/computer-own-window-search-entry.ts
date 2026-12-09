// Computer use and Orca's own windows (BAD-1376): the Settings search entry of its card, kept out of
// the pane catalog so that shared file stays under its line budget. The title matches the card.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { bestOfSearchEntry } from '../best-of/best-of-search-entry'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywordTranslator } from '@/components/settings/search/settings-search-keywords'

export function computerOwnWindowSearchEntry(t: Translate = translate): SettingsSearchEntry {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return {
    title: t('fork.computerOwnWindow.title', 'Computer use in Orca windows'),
    description: t(
      'fork.settingsPane.search.computerOwnWindow',
      "Let `orca computer` click and type in Orca's own windows. Off: agents can look at them but not act."
    ),
    keywords: [
      ...translateSearchKeyword('fork.computerOwnWindow.keyword.computerUse', 'computer use'),
      ...translateSearchKeyword('fork.computerOwnWindow.keyword.desktop', 'desktop'),
      ...translateSearchKeyword('fork.computerOwnWindow.keyword.click', 'click'),
      ...translateSearchKeyword('fork.computerOwnWindow.keyword.type', 'type'),
      ...translateSearchKeyword('fork.computerOwnWindow.keyword.approval', 'approval'),
      ...translateSearchKeyword(
        'fork.computerOwnWindow.keyword.forkComputerUseAllowOrcaWindows',
        'forkComputerUseAllowOrcaWindows',
        { englishOnly: true }
      )
    ]
  }
}

/** The last entries of the Agents and workers section, in card order: Best of N, then this one. */
export function agentsTailSearchEntries(t: Translate = translate): SettingsSearchEntry[] {
  return [bestOfSearchEntry(t), computerOwnWindowSearchEntry(t)]
}
