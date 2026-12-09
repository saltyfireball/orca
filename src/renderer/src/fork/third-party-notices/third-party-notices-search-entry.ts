// Third-party notices (BAD-897): the fork pane's About section and the search entry of its card.
// The title matches ForkThirdPartyNoticesSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import { updateChannelSearchEntry } from '../dev-update/update-channel-search-entry'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywordTranslator } from '@/components/settings/search/settings-search-keywords'

export function thirdPartyNoticesSearchEntry(t: Translate = translate): SettingsSearchEntry {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return {
    title: t('fork.thirdPartyNotices.title', 'Third-party notices'),
    description: t(
      'fork.settingsPane.search.thirdPartyNotices',
      'The licenses of the open-source software this app includes.'
    ),
    keywords: [
      ...translateSearchKeyword('fork.thirdPartyNotices.keyword.about', 'about'),
      ...translateSearchKeyword('fork.thirdPartyNotices.keyword.license', 'license'),
      ...translateSearchKeyword('fork.thirdPartyNotices.keyword.licenses', 'licenses'),
      ...translateSearchKeyword('fork.thirdPartyNotices.keyword.notices', 'notices'),
      ...translateSearchKeyword('fork.thirdPartyNotices.keyword.openSource', 'open source'),
      ...translateSearchKeyword('fork.thirdPartyNotices.keyword.copyright', 'copyright'),
      ...translateSearchKeyword('fork.thirdPartyNotices.keyword.mit', 'mit')
    ]
  }
}

/** The About section's title, description and search entries, for the pane catalog. */
export function getForkAboutSectionParts(
  t: Translate = translate
): [title: string, description: string, entries: SettingsSearchEntry[]] {
  return [
    t('fork.settingsPane.about.title', 'About'),
    t(
      'fork.settingsPane.about.description',
      'The update channel and the licenses of the software this app includes.'
    ),
    [updateChannelSearchEntry(t), thirdPartyNoticesSearchEntry(t)]
  ]
}
