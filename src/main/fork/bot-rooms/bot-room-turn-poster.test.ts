// BAD-1150 proof: a room member's turn names who posted what it serves in a custom ACP agent's
// `_meta.orca.author.poster`, from the host's record of each post: the owner only for a post typed
// at this computer's window or on a device the owner marked; the owner token's, an unmarked
// device's, a bot's, an item's, a report's and an automation's are not; a hand-off is `handoff`
// unless what it continues is less trusted. A remote member's question reads `unknown` there.
// Real: the RPC dispatcher, room store (SQLite), BotGroupRuntime, hand-offs, owner token store,
// device registry and the owner's device marks.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BotGroupMessage } from '../../../shared/bots/groups/bot-group'
import type { AutomationRunMessage } from '../../../shared/automations/automation-run-message'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcRequest } from '../../runtime/rpc/core'
import type { RpcCallerIdentity } from '../../runtime/rpc/callers/rpc-caller-identity'
import { BOT_GROUP_METHODS } from '../../runtime/rpc/methods/bots/groups/bot-groups'
import { forkBotRoomMethods } from '../../runtime/rpc/methods/fork/fork-bot-rooms'
import { FORK_DEVICE_APPROVAL_METHODS } from '../../runtime/rpc/methods/fork/fork-device-approval'
import { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import { OwnerTokenStore } from '../owner-token/owner-token-store'
import { botGroupTurnBody } from '../../bots/groups/bot-group-turn-body'
import { forkCustomAcpTurnMeta } from '../custom-acp-agents/custom-acp-turn-author'
import { attachForkDeviceApproval } from '../device-approval/device-approval-service'
import { resetForkOwnerDeviceMarksForTests } from '../device-approval/owner-device-marks'
import { resetForkInboxSourcesForTests } from '../idle-recovery/idle-recovery-sources'
import { room } from '../bot-room-hops/bot-room-hops-test-room'

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bot-room-turn-poster-'))
})
afterEach(() => {
  resetForkInboxSourcesForTests()
  resetForkOwnerDeviceMarksForTests()
  rmSync(dir, { recursive: true, force: true })
})

const call = (method: string, params: Record<string, unknown>): RpcRequest => ({
  id: 'req-1',
  authToken: 'tok',
  method,
  params
})

const DESKTOP: RpcCallerIdentity = { kind: 'desktop' }

async function setup() {
  const r = room({})
  const tokens = new OwnerTokenStore(dir)
  const token = (await tokens.mint()).token
  const registry = new DeviceRegistry(dir)
  const phone = registry.addDevice('Pocket phone', 'mobile')
  attachForkDeviceApproval(
    {
      getDeviceRegistry: () => registry,
      revokeMobileDevice: async (id) => ({ revoked: registry.removeDevice(id) }),
      revokeRuntimeAccess: (id) => registry.removeDevice(id)
    },
    {
      userDataPath: dir,
      runtime: {
        parts: { host: { requireStore: () => ({ getSettings: () => ({}) }) } }
      }
    }
  )
  const dispatcher = new RpcDispatcher({
    runtime: r.runtime,
    methods: [
      ...BOT_GROUP_METHODS,
      ...forkBotRoomMethods(() => tokens),
      ...FORK_DEVICE_APPROVAL_METHODS
    ]
  })
  const ok = async (request: RpcRequest, caller?: RpcCallerIdentity) => {
    const result = await dispatcher.dispatch(request, caller ? { caller } : undefined)
    expect(result).toMatchObject({ ok: true })
    await r.settled()
    return result.ok ? result.result : undefined
  }
  /** The owner's post sent from `caller`, through the room's send method. */
  const typed = async (caller: RpcCallerIdentity): Promise<BotGroupMessage> => {
    const id = crypto.randomUUID()
    await ok(
      call('bots.groups.send', {
        groupId: r.group.id,
        revision: r.groups.store.room(r.group.id, undefined).revision,
        messageId: id,
        text: 'Plan the launch'
      }),
      caller
    )
    return r.groups.store.message(id)!
  }
  const posted = async (params: Record<string, unknown>): Promise<BotGroupMessage> => {
    const result = await ok(
      call('fork.botRooms.post', { ownerToken: token, groupId: r.group.id, ...params })
    )
    const id = result && typeof result === 'object' && 'id' in result ? String(result.id) : ''
    return r.groups.store.message(id)!
  }
  const markPhone = (own: boolean) =>
    ok(call('fork.devices.markOwn', { deviceId: phone.deviceId, own }), DESKTOP)
  return { ...r, registry, phone, typed, posted, markPhone }
}

/** What a custom ACP agent reads on the member's turn, built as the room builds it. */
function authorOf(message: BotGroupMessage, original: BotGroupMessage = message) {
  const body = botGroupTurnBody({
    message,
    original,
    member: { botId: 'bot-d', botName: 'Di' },
    peerNames: [],
    roomName: 'Harbor',
    context: '[]'
  })
  return forkCustomAcpTurnMeta('custom-acp', body, { origin: 'host' })?.orca.author
}

const RUN: AutomationRunMessage = {
  runId: 'run-1',
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the poster reads only that a run is there; the schema checks only id and name.
  automation: { id: 'auto-1', name: 'Tide check' } as AutomationRunMessage['automation'],
  trigger: 'manual',
  instructionsLength: 15,
  forkMaker: { kind: 'owner' }
}

describe('the poster of a room turn', () => {
  it('reads each kind of post from the host record', async () => {
    const h = await setup()
    const room = { kind: 'room', roomId: 'room-1' }
    expect(authorOf(await h.typed(DESKTOP))).toEqual({ ...room, poster: 'owner' })
    // A paired device the owner has not marked, and the owner token's post, are not the owner.
    const fromPhone = await h.typed({ kind: 'paired-device', deviceId: h.phone.deviceId })
    expect(authorOf(fromPhone)).toEqual({ ...room, poster: 'unknown' })
    expect(authorOf(await h.posted({ text: 'Plan the launch' }))).toEqual({
      ...room,
      poster: 'unknown'
    })
    expect(authorOf(await h.posted({ asBotId: 'bot-a', text: 'From outside' }))).toEqual({
      ...room,
      poster: 'bot'
    })
    expect(authorOf(h.agentLine('items-1', 'bot-a', 'fromItems'))).toEqual({
      ...room,
      poster: 'item'
    })
    expect(authorOf(h.agentLine('reports-1', 'bot-a', 'fromReports'))).toEqual({
      ...room,
      poster: 'report'
    })
    // As a room automation's run stores its post (bot-group-automation-run.ts).
    const run = h.groups.store.append({
      id: 'run-post',
      groupId: h.group.id,
      author: { kind: 'owner' },
      text: 'Check the tides',
      createdAt: 0,
      automationRun: RUN,
      turns: []
    })
    expect(authorOf(run)).toEqual({ ...room, maker: 'owner', poster: 'automation' })

    // Marked by the owner in this computer's window: the phone's post is the owner's, named.
    await h.markPhone(true)
    expect(authorOf(fromPhone)).toEqual({ ...room, poster: 'owner', device: 'Pocket phone' })
    await h.markPhone(false)
    expect(authorOf(fromPhone)).toEqual({ ...room, poster: 'unknown' })
    await h.markPhone(true)
    h.registry.removeDevice(h.phone.deviceId)
    expect(authorOf(fromPhone)).toEqual({ ...room, poster: 'unknown' })
  })

  it('takes the least trusted post a hand-off serves', async () => {
    const h = await setup()
    const owner = await h.typed(DESKTOP)
    const [woken] = await h.reply(owner.id, owner.turns[0]!.botId, '@Di have a look.')
    expect(woken).toMatchObject({ mentioned: true })
    // The owner's post handed off: the hand-off is less trusted.
    expect(authorOf(woken!, h.groups.store.message(owner.id)!)).toMatchObject({
      poster: 'handoff'
    })
    // An unmarked phone's post handed off: unknown wins over the hand-off.
    const phone = await h.typed({ kind: 'paired-device', deviceId: h.phone.deviceId })
    const [fromPhone] = await h.reply(phone.id, phone.turns[0]!.botId, '@Di have a look.')
    const original = h.groups.store.message(phone.id)!
    expect(authorOf(fromPhone!, original)).toMatchObject({ poster: 'unknown' })
    // Marked, the phone's post is the owner's, and the hand-off is again the least trusted.
    await h.markPhone(true)
    expect(authorOf(fromPhone!, original)).toEqual({
      kind: 'room',
      roomId: 'room-1',
      poster: 'handoff'
    })
  })

  // Invariant (FORK.md "Room poster"): a custom agent may treat poster owner as a turn no member's
  // @mention woke. Changing this needs the agent side told first.
  it('never reads owner on a turn a mention woke', async () => {
    const h = await setup()
    await h.markPhone(true)
    const owners = [
      await h.typed(DESKTOP),
      await h.typed({ kind: 'paired-device', deviceId: h.phone.deviceId })
    ]
    for (const owner of owners) {
      expect(authorOf(owner)).toMatchObject({ poster: 'owner' })
      expect(authorOf({ ...owner, mentioned: true }, owner)).toMatchObject({ poster: 'handoff' })
      const [woken] = await h.reply(owner.id, owner.turns[0]!.botId, '@Di have a look.')
      expect(woken).toMatchObject({ mentioned: true })
      expect(authorOf(woken!, h.groups.store.message(owner.id)!)?.poster).toBe('handoff')
    }
  })
})
