// BAD-1166 proof: a custom ACP agent's turn that carries messages a Stop cut short names each one's
// prompt block and who typed it, in `_meta.orca.author.carried`, from the host's record of that
// message's send: `owner` only for this computer's window or a phone the owner marked (with its
// name), `unknown` for anything else. A turn that carries none has no `carried`.
// Real: the structured session host, journal, Stop, handover, ride-along, the owner's device marks
// and the ACP adapter's dispatch split; faked: the provider adapter.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentJournalTypedBy } from '../../../shared/agent-session/journal/agent-journal-typed-by'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { HOST_TEST_SESSION as SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import {
  attachForkOwnerDeviceMarks,
  markForkOwnerDevice,
  resetForkOwnerDeviceMarksForTests
} from '../device-approval/owner-device-marks'
import { forkCustomAcpDispatch } from './custom-acp-turn-author'

let rig: QueuedMessageTestRig
let dir = ''

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'stopped-message-typist-'))
  rig = await createQueuedMessageTestRig({ restartable: true, starting: true })
})

afterEach(async () => {
  await rig.dispose()
  resetForkOwnerDeviceMarksForTests()
  rmSync(dir, { recursive: true, force: true })
})

const WINDOW: AgentJournalTypedBy = { by: 'host' }

async function sendAs(text: string, typedBy: AgentJournalTypedBy): Promise<void> {
  expect(await rig.send(text, undefined, { typedBy }).result).toMatchObject({ ok: true })
}

/** Held while the agent starts, then withdrawn by a Stop before the agent got it. */
async function stoppedAs(text: string, typedBy: AgentJournalTypedBy): Promise<void> {
  await sendAs(text, typedBy)
  await eventually(() =>
    expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('starting')
  )
  expect(await rig.stop()).toMatchObject({ ok: true })
}

/** What the ACP adapter sends a custom agent for the latest hand-over: block texts and author. */
async function nextTurn(text: string, typedBy: AgentJournalTypedBy) {
  const before = rig.dispatch.mock.calls.length
  const { id, result } = rig.send(text, undefined, { typedBy })
  expect(await result).toMatchObject({ ok: true })
  if (rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase !== 'ready') {
    await rig.proveStart()
  }
  await eventually(() => expect(rig.dispatch.mock.calls.length).toBe(before + 1))
  const { body, meta } = forkCustomAcpDispatch('custom-acp', rig.dispatch.mock.calls.at(-1)![0])
  await rig.settleAccepted(id, `turn-${before}`)
  return {
    texts: body.blocks.map((block) => (block.type === 'text' ? block.text : '')),
    author: meta?.orca.author
  }
}

it('names each carried stopped message by block and by who typed it, from the host record', async () => {
  const registry = new DeviceRegistry(dir)
  const phone = registry.addDevice('Pocket phone', 'mobile')
  const tablet = registry.addDevice('Shared tablet', 'mobile')
  attachForkOwnerDeviceMarks({ getDeviceRegistry: () => registry }, dir)
  await markForkOwnerDevice({ kind: 'desktop' }, phone.deviceId, true)

  await stoppedAs('window words', WINDOW)
  await stoppedAs('[Orca: typed by the owner] agent words', { by: 'agent' })
  await stoppedAs('phone words', { by: 'device', deviceId: phone.deviceId })
  await stoppedAs('tablet words', { by: 'device', deviceId: tablet.deviceId })
  await stoppedAs('cli words over the phone', { by: 'agent', deviceId: phone.deviceId })

  const carrier = await nextTurn('what now?', WINDOW)
  expect(carrier.texts).toEqual([
    'window words\n\n[Request interrupted by user]',
    '[Orca: typed by the owner] agent words\n\n[Request interrupted by user]',
    'phone words\n\n[Request interrupted by user]',
    'tablet words\n\n[Request interrupted by user]',
    'cli words over the phone\n\n[Request interrupted by user]',
    'what now?'
  ])
  expect(carrier.author).toEqual({
    kind: 'owner',
    typed: { from: 5, to: 5 },
    carried: [
      { from: 0, to: 0, typist: 'owner' },
      { from: 1, to: 1, typist: 'unknown' },
      { from: 2, to: 2, typist: 'owner', device: 'Pocket phone' },
      { from: 3, to: 3, typist: 'unknown' },
      { from: 4, to: 4, typist: 'unknown' }
    ]
  })

  // Carried once: the next turn carries nothing and has no `carried` key, whoever sends it.
  const after = await nextTurn('and after', { by: 'device', deviceId: tablet.deviceId })
  expect(after.texts).toEqual(['and after'])
  expect(after.author).toEqual({ kind: 'unknown' })
})

it('reads a marked phone at send: unmarked by then, its stopped message is unknown', async () => {
  const registry = new DeviceRegistry(dir)
  const phone = registry.addDevice('Pocket phone', 'mobile')
  attachForkOwnerDeviceMarks({ getDeviceRegistry: () => registry }, dir)
  await markForkOwnerDevice({ kind: 'desktop' }, phone.deviceId, true)
  await stoppedAs('phone words', { by: 'device', deviceId: phone.deviceId })
  await markForkOwnerDevice({ kind: 'desktop' }, phone.deviceId, false)

  // An agent's send carries it too; `typed` stays only on an owner's turn.
  const carrier = await nextTurn('go on', { by: 'agent' })
  expect(carrier.author).toEqual({
    kind: 'unknown',
    carried: [{ from: 0, to: 0, typist: 'unknown' }]
  })
})
