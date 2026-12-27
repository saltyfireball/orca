import { codexProviderHandle } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../../../testing/agent-session-record-test-fixture'
import type { AgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'

/** A Codex chat at rest with no provider session yet. */
export function hostTestRestingOptionsRecord(sessionId = 'session-1'): AgentSessionRecord {
  return agentSessionRecordFixture({
    sessionId,
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: '/homes/a' },
    providerHandleChain: [],
    location: { executionHostId: 'local', wslDistro: null },
    options: {}
  })
}

export const HOST_TEST_RESTING_OPTIONS_CREATED_LINKS = [
  {
    origin: 'created',
    linkId: 'link-1',
    mintedAtFence: 1,
    observedAt: 1,
    handle: codexProviderHandle('provider-session-1')
  }
] satisfies AgentSessionRecord['providerHandleChain']
