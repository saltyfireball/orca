// Endpoint failover (SLRM-2267, FORK.md): the Remote servers section of the fork's Settings pane,
// its title, description and search entry. Kept apart from fork-settings-pane-catalog.ts, which
// spreads it. The entry title is the card's own heading text (ForkEndpointFailoverSetting.tsx).
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import type { Translate } from '@/i18n/use-translate'
import { stablyCloudSearchEntry } from '../stably-cloud/stably-cloud-search-entry'
import { feedbackEndpointSearchEntry } from '../feedback-endpoint/feedback-endpoint-search-entry'
import { blackfishConnectorSearchEntry } from '../blackfish-connector/blackfish-connector-search-entry'
import { linearTokenCommandSearchEntry } from '../linear-token-command/linear-token-command-search-entry'
import { searchKeywordTranslator } from '@/components/settings/search/settings-search-keywords'

export function getForkRemoteSettingsSectionParts(
  t: Translate
): [title: string, description: string, entries: SettingsSearchEntry[]] {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return [
    t('fork.settingsPane.remote.title', 'Remote servers'),
    t(
      'fork.settingsPane.remote.description',
      'How this desktop reaches and watches the remote servers it is paired with, its heartbeat, which devices may pair with it, and webhooks it accepts.'
    ),
    [
      {
        title: t('fork.endpointFailover.title', 'Server routes'),
        description: t(
          'fork.settingsPane.search.endpointFailover',
          'Use another address of a remote server when one stops answering, and move back.'
        ),
        keywords: [
          ...translateSearchKeyword('fork.endpointFailover.keyword.remote', 'remote'),
          ...translateSearchKeyword('fork.endpointFailover.keyword.server', 'server'),
          ...translateSearchKeyword('fork.endpointFailover.keyword.failover', 'failover'),
          ...translateSearchKeyword('fork.endpointFailover.keyword.fallback', 'fallback'),
          ...translateSearchKeyword('fork.endpointFailover.keyword.lan', 'lan'),
          ...translateSearchKeyword('fork.endpointFailover.keyword.tailscale', 'tailscale'),
          ...translateSearchKeyword('fork.endpointFailover.keyword.address', 'address'),
          ...translateSearchKeyword('fork.endpointFailover.keyword.endpoint', 'endpoint'),
          ...translateSearchKeyword(
            'fork.endpointFailover.keyword.forkEndpointFailover',
            'forkEndpointFailover',
            { englishOnly: true }
          )
        ]
      },
      // SLRM-2311: the Server health and Heartbeat cards (their headings).
      {
        title: t('fork.serverHealth.title', 'Server health'),
        description: t(
          'fork.settingsPane.search.serverHealth',
          'Alert when a paired server stops answering and when it is back.'
        ),
        keywords: [
          ...translateSearchKeyword('fork.serverHealth.keyword.offline', 'offline'),
          ...translateSearchKeyword('fork.serverHealth.keyword.down', 'down'),
          ...translateSearchKeyword('fork.serverHealth.keyword.outage', 'outage'),
          ...translateSearchKeyword('fork.serverHealth.keyword.alert', 'alert'),
          ...translateSearchKeyword('fork.serverHealth.keyword.monitor', 'monitor'),
          ...translateSearchKeyword(
            'fork.serverHealth.keyword.forkServerHealth',
            'forkServerHealth',
            { englishOnly: true }
          )
        ]
      },
      {
        title: t('fork.serverHeartbeat.title', 'Heartbeat'),
        description: t(
          'fork.settingsPane.search.serverHeartbeat',
          'Call a monitor address every few seconds so it notices when this host stops.'
        ),
        keywords: [
          ...translateSearchKeyword('fork.serverHeartbeat.keyword.heartbeat', 'heartbeat'),
          ...translateSearchKeyword('fork.serverHeartbeat.keyword.healthchecks', 'healthchecks'),
          ...translateSearchKeyword('fork.serverHeartbeat.keyword.uptime', 'uptime'),
          ...translateSearchKeyword('fork.serverHeartbeat.keyword.ping', 'ping'),
          ...translateSearchKeyword(
            'fork.serverHeartbeat.keyword.forkServerHeartbeatUrl',
            'forkServerHeartbeatUrl',
            { englishOnly: true }
          )
        ]
      },
      // SLRM-2271: the Device approval and Webhooks cards (their headings).
      {
        title: t('fork.deviceApproval.title', 'Device approval'),
        description: t(
          'fork.settingsPane.search.deviceApproval',
          'A newly paired device waits until an approved device or this host approves it.'
        ),
        keywords: [
          ...translateSearchKeyword('fork.deviceApproval.keyword.pairing', 'pairing'),
          ...translateSearchKeyword('fork.deviceApproval.keyword.pair', 'pair'),
          ...translateSearchKeyword('fork.deviceApproval.keyword.approve', 'approve'),
          ...translateSearchKeyword('fork.deviceApproval.keyword.device', 'device'),
          ...translateSearchKeyword('fork.deviceApproval.keyword.phone', 'phone'),
          ...translateSearchKeyword('fork.deviceApproval.keyword.revoke', 'revoke'),
          ...translateSearchKeyword(
            'fork.deviceApproval.keyword.forkDeviceApproval',
            'forkDeviceApproval',
            { englishOnly: true }
          )
        ]
      },
      // BAD-737: the Owner token card.
      {
        title: t('fork.ownerToken.title', 'Owner token'),
        description: t(
          'fork.settingsPane.search.ownerToken',
          'Let a tool outside Orca, such as an MCP server, answer bot items as you.'
        ),
        keywords: [
          ...translateSearchKeyword('fork.ownerToken.keyword.owner', 'owner'),
          ...translateSearchKeyword('fork.ownerToken.keyword.token', 'token'),
          ...translateSearchKeyword('fork.ownerToken.keyword.mcp', 'mcp'),
          ...translateSearchKeyword('fork.ownerToken.keyword.answer', 'answer'),
          ...translateSearchKeyword('fork.ownerToken.keyword.item', 'item'),
          ...translateSearchKeyword('fork.ownerToken.keyword.revoke', 'revoke'),
          ...translateSearchKeyword('fork.ownerToken.keyword.rotate', 'rotate')
        ]
      },
      {
        title: t('fork.webhooks.title', 'Webhooks'),
        description: t(
          'fork.settingsPane.search.webhooks',
          'Start an automation when a signed webhook arrives, such as a failed CI run.'
        ),
        keywords: [
          ...translateSearchKeyword('fork.webhooks.keyword.webhook', 'webhook'),
          ...translateSearchKeyword('fork.webhooks.keyword.automation', 'automation'),
          ...translateSearchKeyword('fork.webhooks.keyword.ci', 'ci'),
          ...translateSearchKeyword('fork.webhooks.keyword.github', 'github'),
          ...translateSearchKeyword('fork.webhooks.keyword.trigger', 'trigger'),
          ...translateSearchKeyword('fork.webhooks.keyword.forkWebhooks', 'forkWebhooks', {
            englishOnly: true
          })
        ]
      },
      // BAD-895: the Feedback address card.
      feedbackEndpointSearchEntry(t),
      // BAD-896: the upstream cloud services card.
      stablyCloudSearchEntry(t),
      // BAD-1889: the Blackfish connector key card.
      blackfishConnectorSearchEntry(t),
      // BAD-1387: the Linear from a command card.
      linearTokenCommandSearchEntry(t)
    ]
  ]
}
