import { afterEach, expect, it } from 'vitest'
import { ORCHESTRATION_FORK_PAIRED_START_PERMISSION_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { forkPairedStartPermissionCarry } from './paired-start-permission'
import { withFlatParts } from '../flat-runtime.test-fixture'

type Args = Parameters<typeof forkPairedStartPermissionCarry>
const server = { environmentId: 'env-1', name: 'server', peerFingerprint: 'peer-1' } as Args[1]
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the snapshot reads only the caller's session id.
const caller = { sessionId: 'session-1', workspaceId: 'ws' } as unknown as Args[2]
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the snapshot reads only the start's agent.
const params = { spec: 'work', agent: 'codex' } as Args[3]

function runtimeWith(capabilities: string[]): Args[0] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the capability probe reads the runtime.
  return withFlatParts({
    callOrchestrationWorkerServer: async () => ({
      runtimeId: `rt-${capabilities.length}`,
      capabilities
    })
  }) as unknown as Args[0]
}

function coordinatorChat(mode: 'full-access' | 'ask') {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the snapshot reads only these members of a saved-mode chat.
  setStructuredAgentSessionHost({
    reads: { childLaunchPermissionMode: () => undefined },
    deps: {
      adapter: {},
      store: { getRecord: () => ({ provider: 'claude', permissionMode: mode }) }
    }
  } as never)
}

afterEach(() => setStructuredAgentSessionHost(null))

it('sends the requester decision only for a lineage start to a server that reads it', async () => {
  coordinatorChat('full-access')
  const reads = runtimeWith([ORCHESTRATION_FORK_PAIRED_START_PERMISSION_RUNTIME_CAPABILITY])
  expect(await forkPairedStartPermissionCarry(reads, server, caller, params, true)).toEqual({
    forkCoordinatorPermission: { agent: 'claude', mode: 'full-access' }
  })
  expect(await forkPairedStartPermissionCarry(reads, server, caller, params, false)).toEqual({})
  const old = { ...server, peerFingerprint: 'peer-old' } as Args[1]
  expect(await forkPairedStartPermissionCarry(runtimeWith([]), old, caller, params, true)).toEqual(
    {}
  )
})

it('sends a teammate-turn Ask as Ask', async () => {
  coordinatorChat('ask')
  const reads = runtimeWith([ORCHESTRATION_FORK_PAIRED_START_PERMISSION_RUNTIME_CAPABILITY])
  expect(await forkPairedStartPermissionCarry(reads, server, caller, params, true)).toEqual({
    forkCoordinatorPermission: { agent: 'claude', mode: 'ask' }
  })
})
