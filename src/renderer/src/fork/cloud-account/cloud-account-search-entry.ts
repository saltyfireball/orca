// Settings > Account and cloud (BAD-1956, FORK.md "Blackfish Cloud is the default provider"):
// upstream's account section, near the top of Settings, renamed and given the cloud provider choice
// so a person finds which cloud they sign in to where they sign in. The entry title is the row's own
// label (ForkCloudProviderRow), which is how a search jump finds it.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { searchKeywordTranslator } from '@/components/settings/search/settings-search-keywords'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function forkCloudAccountSectionTitle(t: Translate = translate): string {
  return t('fork.cloudAccount.title', 'Account and cloud')
}

export function forkCloudProviderRowLabel(t: Translate = translate): string {
  return t('fork.cloudAccount.providerLabel', 'Cloud provider')
}

export function forkCloudProviderSearchEntry(t: Translate = translate): SettingsSearchEntry {
  const keyword = searchKeywordTranslator(t)
  return {
    title: forkCloudProviderRowLabel(t),
    description: t(
      'fork.cloudAccount.searchDescription',
      'Sign in to Blackfish Cloud or Orca Cloud, and choose which one this computer uses.'
    ),
    keywords: [
      ...keyword('fork.cloudAccount.keyword.blackfish', 'Blackfish', { englishOnly: true }),
      ...keyword('fork.cloudAccount.keyword.orca', 'Orca', { englishOnly: true }),
      ...keyword('fork.cloudAccount.keyword.cloud', 'cloud'),
      ...keyword('fork.cloudAccount.keyword.signIn', 'sign in'),
      ...keyword('fork.cloudAccount.keyword.account', 'account'),
      ...keyword('fork.cloudAccount.keyword.provider', 'provider'),
      ...keyword('fork.cloudAccount.keyword.forkCloudProvider', 'forkCloudProvider', {
        englishOnly: true
      })
    ]
  }
}
