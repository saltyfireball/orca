// Quick task (SLRM-2428): the Settings search entry of the quick task card, kept out of the pane
// catalog so that shared file stays under its line budget. The title matches ForkQuickTaskSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '@/components/settings/search/settings-search-keywords'

export function quickTaskSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('fork.quickTask.settings.title', 'Quick task'),
    description: t(
      'fork.settingsPane.search.quickTask',
      'A global shortcut opens a box; the task goes to the bot that owns it.'
    ),
    // Setting keys and plain English terms, the same in every language.
    keywords: searchKeywords(
      [
        ['fork.quickTask.keyword.quickTask', 'quick task'],
        ['fork.quickTask.keyword.shortcut', 'shortcut'],
        ['fork.quickTask.keyword.hotkey', 'hotkey'],
        ['fork.quickTask.keyword.router', 'router'],
        ['fork.quickTask.keyword.dispatcher', 'dispatcher'],
        ['fork.quickTask.keyword.dictate', 'dictate'],
        [
          'fork.quickTask.keyword.forkQuickTask',
          'forkQuickTask',
          {
            englishOnly: true
          }
        ],
        [
          'fork.quickTask.keyword.forkQuickTaskShortcut',
          'forkQuickTaskShortcut',
          { englishOnly: true }
        ],
        [
          'fork.quickTask.keyword.forkQuickTaskRouterBot',
          'forkQuickTaskRouterBot',
          { englishOnly: true }
        ],
        [
          'fork.quickTask.keyword.forkQuickTaskPlacementCommand',
          'forkQuickTaskPlacementCommand',
          { englishOnly: true }
        ]
      ],
      t
    )
  }
}
