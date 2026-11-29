import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { AgentMessageSource } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { NativeChatAgentMessageCard } from './NativeChatAgentMessageCard'

// BAD-1075: senders this chat cannot find live, each by what its mail saved: a bot on a custom ACP
// agent sending as a service, a bot whose chat has closed, a service that named no bot, and a paired
// computer's coordinator.
export const savedSenders = defineFixture({
  width: 440,
  // No runtime to list bots from here, so the rows draw what each mail carried.
  store: { settings: { ...getDefaultSettings('/home/fixture'), botsEnabled: false } },
  render: () => (
    <div className="space-y-4 bg-chat-pane p-4">
      {[
        {
          party: { address: 'unknown', terminalHandle: null, orcaSessionId: null },
          name: 'Lantern',
          bot: true as const,
          botAvatar: 'mascot:A1'
        },
        {
          party: {
            address: 'orca_session_id:11111111-2222-4333-8444-555555555555',
            terminalHandle: null,
            orcaSessionId: null
          },
          name: 'Pebble',
          agent: 'custom-acp',
          bot: true as const
        },
        {
          party: { address: 'unknown', terminalHandle: null, orcaSessionId: null },
          name: 'a service on Test Mac'
        },
        {
          party: {
            address: 'peer:peerconv_fixture',
            terminalHandle: 'peer:peerconv_fixture',
            orcaSessionId: null
          },
          name: 'Coordinator',
          host: 'Test Laptop'
        }
      ].map((sender) => {
        const from: AgentMessageSource = {
          kind: 'agent',
          senders: [sender],
          orchestration: {
            message: 'mail-notice',
            mailbox: 'term_recipient',
            dispatchId: null,
            messages: []
          }
        }
        return (
          <NativeChatAgentMessageCard
            key={sender.party.address + sender.name}
            message={{
              id: sender.party.address + sender.name,
              role: 'user',
              source: 'transcript',
              blocks: [{ type: 'text', text: 'From the owner: the release notes are ready.' }],
              timestamp: 1_800_000_000_000,
              from
            }}
            from={from}
            runtimeContext={{
              worktreeId: 'agent-message-fixture',
              worktreePath: null,
              target: { kind: 'local' }
            }}
            onRefolded={() => {}}
          />
        )
      })}
    </div>
  )
})
