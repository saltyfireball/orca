// BAD-1092: the stock room owner methods refuse an agent's orca CLI over a device's pairing, over the
// real RPC dispatcher and room store; a person's phone and window still read and post.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it } from 'vitest'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcCallerIdentity } from '../../runtime/rpc/callers/rpc-caller-identity'
import type { RpcRequest } from '../../runtime/rpc/core'
import { BOT_GROUP_METHODS } from '../../runtime/rpc/methods/bots/groups/bot-groups'
import { resetForkInboxSourcesForTests } from '../idle-recovery/idle-recovery-sources'
import { room } from '../bot-room-hops/bot-room-hops-test-room'

afterEach(() => {
  resetForkInboxSourcesForTests()
})

const call = (method: string, params: Record<string, unknown> = {}): RpcRequest => ({
  id: 'req-1',
  authToken: 'tok',
  method,
  params
})

function setup() {
  const r = room({})
  const dispatcher = new RpcDispatcher({ runtime: r.runtime, methods: [...BOT_GROUP_METHODS] })
  const as = (caller: RpcCallerIdentity) => ({ caller })
  return { ...r, dispatcher, as }
}

describe('room owner methods refuse an agent over a pairing', () => {
  it("reads a room for the owner's window and phone, never for an agent's CLI on a pairing", async () => {
    const { dispatcher, as, post, group } = setup()
    post('post-1', [])
    const read = call('bots.groups.read', { groupId: group.id })
    const phone = { kind: 'paired-device', deviceId: 'phone-1' } as const
    expect(await dispatcher.dispatch(read, as(phone))).toMatchObject({ ok: true })
    expect(await dispatcher.dispatch(read, as({ kind: 'desktop' }))).toMatchObject({ ok: true })
    for (const caller of [{ ...phone, agent: true } as const, { kind: 'local-cli' } as const]) {
      expect(await dispatcher.dispatch(read, as(caller))).toMatchObject({ ok: false })
      const send = call('bots.groups.send', {
        groupId: group.id,
        revision: 1,
        messageId: crypto.randomUUID(),
        text: 'Ship it'
      })
      expect(await dispatcher.dispatch(send, as(caller))).toMatchObject({ ok: false })
    }
  })
})
