// PR nudges (BAD-680): the Settings search entry of its card. The title matches ForkPrNudgeSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '@/components/settings/search/settings-search-keywords'

export function prNudgeSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('fork.prNudge.settings.title', 'PR nudges'),
    description: t(
      'fork.settingsPane.search.prNudge',
      'Tell a pull request chat about new review comments and merge conflicts.'
    ),
    keywords: searchKeywords(
      [
        ['fork.prNudge.keyword.pullRequest', 'pull request'],
        ['fork.prNudge.keyword.review', 'review'],
        ['fork.prNudge.keyword.comment', 'comment'],
        ['fork.prNudge.keyword.conflict', 'conflict'],
        ['fork.prNudge.keyword.rebase', 'rebase'],
        ['fork.prNudge.keyword.nudge', 'nudge'],
        [
          'fork.prNudge.keyword.forkPrNudgeEnabled',
          'forkPrNudgeEnabled',
          {
            englishOnly: true
          }
        ],
        [
          'fork.prNudge.keyword.forkPrNudgeCommenters',
          'forkPrNudgeCommenters',
          { englishOnly: true }
        ],
        [
          'fork.prNudge.keyword.forkPrNudgeConflictUpdate',
          'forkPrNudgeConflictUpdate',
          { englishOnly: true }
        ]
      ],
      t
    )
  }
}
