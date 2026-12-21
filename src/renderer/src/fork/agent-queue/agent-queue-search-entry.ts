// SLRM-2098, BAD-2016: the Settings search entries of the agent limit and build slots cards, kept
// out of the pane catalog so that shared file stays under its line budget. The titles match
// ForkAgentQueueSetting and ForkGateSetting.
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { gateSearchEntry } from '../gate/gate-search-entry'

export function agentQueueSearchEntries(t: Translate = translate): SettingsSearchEntry[] {
  return [
    {
      title: t('fork.agentQueue.setting.title', 'Agent limit'),
      description: t(
        'fork.settingsPane.search.agentQueue',
        'Cap how many agents run at once. Launches past the cap wait in a queue.'
      ),
      keywords: ['queue', 'limit', 'cap', 'launch', 'forkAgentQueueEnabled']
    },
    gateSearchEntry(t)
  ]
}
