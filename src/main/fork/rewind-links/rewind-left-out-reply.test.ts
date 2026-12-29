// Fork test (BAD-2198): a chat host's rewind reply names the linked folders whose files were left out,
// and so does the reply to a client that asks again. The desktop and phone hook tests show the notice.
import { afterEach, expect, it, vi } from 'vitest'
import { computeAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { completedStructuredRewind } from '../../native-chat/agent-session-wire/rewind/structured-rewind-replay'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await rig?.dispose()
})

it('names the path left out in the reply, the saved record and a repeated request', async () => {
  rig = await createQueuedMessageTestRig({
    rewind: async () => ({ ok: true }),
    recoverRewind: async () => ({ ok: true })
  })
  await rig.settleAccepted(await rig.workingSend(), 'one')
  const checkpoints = rig.host.deps.rewindCheckpoints!
  vi.spyOn(checkpoints, 'preflightRestoreForRewind').mockResolvedValue(null)
  const restore = vi
    .spyOn(checkpoints, 'restoreForRewind')
    .mockResolvedValue({ ok: true, leftOut: ['lib'] })

  const page = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!page.ok) {
    throw new Error('history refused')
  }
  const { epoch } = await rig.journal().reads.cursor()
  const itemId = page.page.items.find((item) => item.body.kind === 'message')!.itemId
  const fields = { itemId, expectedEpoch: epoch, restoreFiles: true }
  const request = {
    envelope: {
      sessionId: SESSION,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: rig.store.getConversation(SESSION)!.currentFence,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.rewind',
        sessionId: SESSION,
        fields
      })
    },
    ...fields
  }
  const named = { ok: true, value: { itemId, filesRestored: true, filesLeftOut: ['lib'] } }
  expect(await rig.host.mutations.rewind(QUEUED_RIG_CALLER, request)).toMatchObject(named)
  // What a repeated request is answered from once its saved outcome is gone.
  expect(
    completedStructuredRewind(
      rig.store.getRecord(SESSION)?.rewind,
      QUEUED_RIG_CALLER.callerKey,
      request.envelope.clientOperationId
    )
  ).toMatchObject(named.value)
  expect(await rig.host.mutations.rewind(QUEUED_RIG_CALLER, request)).toMatchObject(named)
  expect(restore).toHaveBeenCalledTimes(1)
})
