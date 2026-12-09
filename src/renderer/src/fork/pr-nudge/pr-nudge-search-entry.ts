// PR nudges (BAD-680): the Settings search entry of its card. The title matches ForkPrNudgeSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywordTranslator } from '@/components/settings/search/settings-search-keywords'

export function prNudgeSearchEntry(t: Translate = translate): SettingsSearchEntry {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return {
    title: t('fork.prNudge.settings.title', 'PR nudges'),
    description: t(
      'fork.settingsPane.search.prNudge',
      'Tell a pull request chat about new review comments and merge conflicts.'
    ),
    keywords: [
      ...translateSearchKeyword('fork.prNudge.keyword.pullRequest', 'pull request'),
      ...translateSearchKeyword('fork.prNudge.keyword.review', 'review'),
      ...translateSearchKeyword('fork.prNudge.keyword.comment', 'comment'),
      ...translateSearchKeyword('fork.prNudge.keyword.conflict', 'conflict'),
      ...translateSearchKeyword('fork.prNudge.keyword.rebase', 'rebase'),
      ...translateSearchKeyword('fork.prNudge.keyword.nudge', 'nudge'),
      ...translateSearchKeyword('fork.prNudge.keyword.forkPrNudgeEnabled', 'forkPrNudgeEnabled', {
        englishOnly: true
      }),
      ...translateSearchKeyword(
        'fork.prNudge.keyword.forkPrNudgeCommenters',
        'forkPrNudgeCommenters',
        { englishOnly: true }
      ),
      ...translateSearchKeyword(
        'fork.prNudge.keyword.forkPrNudgeConflictUpdate',
        'forkPrNudgeConflictUpdate',
        { englishOnly: true }
      )
    ]
  }
}
