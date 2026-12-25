// Endpoint failover (SLRM-2267, FORK.md): the Remote servers section of the fork's Settings pane,
// its title, description and search entry. Kept apart from fork-settings-pane-catalog.ts, which
// spreads it. The entry title is the card's own heading text (ForkEndpointFailoverSetting.tsx).
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import type { Translate } from '@/i18n/use-translate'
import { stablyCloudSearchEntry } from '../stably-cloud/stably-cloud-search-entry'
import { feedbackEndpointSearchEntry } from '../feedback-endpoint/feedback-endpoint-search-entry'
import { blackfishConnectorSearchEntry } from '../blackfish-connector/blackfish-connector-search-entry'
import { linearTokenCommandSearchEntry } from '../linear-token-command/linear-token-command-search-entry'
import { searchKeywords } from '@/components/settings/search/settings-search-keywords'

export function getForkRemoteSettingsSectionParts(
  t: Translate
): [title: string, description: string, entries: SettingsSearchEntry[]] {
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
        keywords: searchKeywords(
          [
            ['fork.endpointFailover.keyword.remote', 'remote'],
            ['fork.endpointFailover.keyword.server', 'server'],
            ['fork.endpointFailover.keyword.failover', 'failover'],
            ['fork.endpointFailover.keyword.fallback', 'fallback'],
            ['fork.endpointFailover.keyword.lan', 'lan'],
            ['fork.endpointFailover.keyword.tailscale', 'tailscale'],
            ['fork.endpointFailover.keyword.address', 'address'],
            ['fork.endpointFailover.keyword.endpoint', 'endpoint'],
            [
              'fork.endpointFailover.keyword.forkEndpointFailover',
              'forkEndpointFailover',
              { englishOnly: true }
            ]
          ],
          t
        )
      },
      // SLRM-2311: the Server health and Heartbeat cards (their headings).
      {
        title: t('fork.serverHealth.title', 'Server health'),
        description: t(
          'fork.settingsPane.search.serverHealth',
          'Alert when a paired server stops answering and when it is back.'
        ),
        keywords: searchKeywords(
          [
            ['fork.serverHealth.keyword.offline', 'offline'],
            ['fork.serverHealth.keyword.down', 'down'],
            ['fork.serverHealth.keyword.outage', 'outage'],
            ['fork.serverHealth.keyword.alert', 'alert'],
            ['fork.serverHealth.keyword.monitor', 'monitor'],
            [
              'fork.serverHealth.keyword.forkServerHealth',
              'forkServerHealth',
              { englishOnly: true }
            ]
          ],
          t
        )
      },
      {
        title: t('fork.serverHeartbeat.title', 'Heartbeat'),
        description: t(
          'fork.settingsPane.search.serverHeartbeat',
          'Call a monitor address every few seconds so it notices when this host stops.'
        ),
        keywords: searchKeywords(
          [
            ['fork.serverHeartbeat.keyword.heartbeat', 'heartbeat'],
            ['fork.serverHeartbeat.keyword.healthchecks', 'healthchecks'],
            ['fork.serverHeartbeat.keyword.uptime', 'uptime'],
            ['fork.serverHeartbeat.keyword.ping', 'ping'],
            [
              'fork.serverHeartbeat.keyword.forkServerHeartbeatUrl',
              'forkServerHeartbeatUrl',
              { englishOnly: true }
            ]
          ],
          t
        )
      },
      // SLRM-2271: the Device approval and Webhooks cards (their headings).
      {
        title: t('fork.deviceApproval.title', 'Device approval'),
        description: t(
          'fork.settingsPane.search.deviceApproval',
          'A newly paired device waits until an approved device or this host approves it.'
        ),
        keywords: searchKeywords(
          [
            ['fork.deviceApproval.keyword.pairing', 'pairing'],
            ['fork.deviceApproval.keyword.pair', 'pair'],
            ['fork.deviceApproval.keyword.approve', 'approve'],
            ['fork.deviceApproval.keyword.device', 'device'],
            ['fork.deviceApproval.keyword.phone', 'phone'],
            ['fork.deviceApproval.keyword.revoke', 'revoke'],
            [
              'fork.deviceApproval.keyword.forkDeviceApproval',
              'forkDeviceApproval',
              { englishOnly: true }
            ]
          ],
          t
        )
      },
      // BAD-737: the Owner token card.
      {
        title: t('fork.ownerToken.title', 'Owner token'),
        description: t(
          'fork.settingsPane.search.ownerToken',
          'Let a tool outside Orca, such as an MCP server, answer bot items as you.'
        ),
        keywords: searchKeywords(
          [
            ['fork.ownerToken.keyword.owner', 'owner'],
            ['fork.ownerToken.keyword.token', 'token'],
            ['fork.ownerToken.keyword.mcp', 'mcp'],
            ['fork.ownerToken.keyword.answer', 'answer'],
            ['fork.ownerToken.keyword.item', 'item'],
            ['fork.ownerToken.keyword.revoke', 'revoke'],
            ['fork.ownerToken.keyword.rotate', 'rotate']
          ],
          t
        )
      },
      {
        title: t('fork.webhooks.title', 'Webhooks'),
        description: t(
          'fork.settingsPane.search.webhooks',
          'Start an automation when a signed webhook arrives, such as a failed CI run.'
        ),
        keywords: searchKeywords(
          [
            ['fork.webhooks.keyword.webhook', 'webhook'],
            ['fork.webhooks.keyword.automation', 'automation'],
            ['fork.webhooks.keyword.ci', 'ci'],
            ['fork.webhooks.keyword.github', 'github'],
            ['fork.webhooks.keyword.trigger', 'trigger'],
            [
              'fork.webhooks.keyword.forkWebhooks',
              'forkWebhooks',
              {
                englishOnly: true
              }
            ]
          ],
          t
        )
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
