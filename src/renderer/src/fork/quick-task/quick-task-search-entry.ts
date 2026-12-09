// Quick task (SLRM-2428): the Settings search entry of the quick task card, kept out of the pane
// catalog so that shared file stays under its line budget. The title matches ForkQuickTaskSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywordTranslator } from '@/components/settings/search/settings-search-keywords'

export function quickTaskSearchEntry(t: Translate = translate): SettingsSearchEntry {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return {
    title: t('fork.quickTask.settings.title', 'Quick task'),
    description: t(
      'fork.settingsPane.search.quickTask',
      'A global shortcut opens a box; the task goes to the bot that owns it.'
    ),
    // Setting keys and plain English terms, the same in every language.
    keywords: [
      ...translateSearchKeyword('fork.quickTask.keyword.quickTask', 'quick task'),
      ...translateSearchKeyword('fork.quickTask.keyword.shortcut', 'shortcut'),
      ...translateSearchKeyword('fork.quickTask.keyword.hotkey', 'hotkey'),
      ...translateSearchKeyword('fork.quickTask.keyword.router', 'router'),
      ...translateSearchKeyword('fork.quickTask.keyword.dispatcher', 'dispatcher'),
      ...translateSearchKeyword('fork.quickTask.keyword.dictate', 'dictate'),
      ...translateSearchKeyword('fork.quickTask.keyword.forkQuickTask', 'forkQuickTask', {
        englishOnly: true
      }),
      ...translateSearchKeyword(
        'fork.quickTask.keyword.forkQuickTaskShortcut',
        'forkQuickTaskShortcut',
        { englishOnly: true }
      ),
      ...translateSearchKeyword(
        'fork.quickTask.keyword.forkQuickTaskRouterBot',
        'forkQuickTaskRouterBot',
        { englishOnly: true }
      ),
      ...translateSearchKeyword(
        'fork.quickTask.keyword.forkQuickTaskPlacementCommand',
        'forkQuickTaskPlacementCommand',
        { englishOnly: true }
      )
    ]
  }
}
