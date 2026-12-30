// BAD-2286: what was picked for a chat (mode, account, tools) takes effect before its next message,
// also when it changes again within the minute in which BAD-1316 stops repeated restarts; an agent
// that comes up otherwise gets no message. Real host; the adapter admits a message as the real ones do.
import { expect, it } from 'vitest'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { StructuredAgentSessionInputNotAdmitted } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'

type Launch = { mode: AgentChatPermissionChoice; account: string; tools: string }

async function chat(launched: (picked: Launch, starts: number) => Launch = (picked) => picked) {
  const picked: Launch = { mode: 'ask', account: 'a', tools: 'one' }
  let child: Launch = { ...picked }
  const took: Launch[] = []
  let starts = 0
  const home = (account: string) => ({ variable: 'CLAUDE_CONFIG_DIR', path: `/homes/${account}` })
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    acquiredAccountHome: () => home(picked.account),
    hostDeps: {
      launchTools: {
        outdated: () => picked.tools !== child.tools,
        changed: async () => picked.tools !== child.tools
      } as never
    },
    wrapAdapter: (base) => ({
      ...base,
      acquire: async (input) => {
        starts += 1
        child = { ...launched({ ...picked, mode: input.permissionMode ?? 'ask' }, starts) }
        return base.acquire(input)
      },
      permissionModeRequiresAcquisition: (_id, mode) => mode !== child.mode,
      settlePermissionTransition: async () => true,
      settlesPermissionTransition: () => false,
      // As every real adapter: the message goes in through the host's last check.
      dispatch: async (input) => {
        const admission = await input.admitFreshInput!(
          () => {
            took.push({ ...child })
            return { kind: 'sent', response: Promise.resolve() }
          },
          input.signal,
          'steer'
        )
        if (admission.kind !== 'sent') {
          throw new StructuredAgentSessionInputNotAdmitted(
            undefined,
            admission.kind === 'acquire' ? admission.reason : 'permission'
          )
        }
        return {
          state: 'accepted' as const,
          providerIdentity: { provider: 'claude', sessionId: THREAD, uuid: input.clientMessageId }
        }
      }
    })
  })
  rig.host.deps.launchAccountHome = async () => home(picked.account)
  const send = async (pick: Partial<Launch>) => {
    Object.assign(picked, pick)
    await rig.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: rig.store.getConversation(SESSION)!.currentFence,
      permissionMode: picked.mode,
      now: Date.now()
    })
    const sent = rig.send('Go on')
    expect(await sent.result).toMatchObject({ ok: true })
    return sent.id
  }
  const say = async (pick: Partial<Launch>) => {
    const before = took.length
    await send(pick)
    await eventually(() => expect(took).toHaveLength(before + 1))
    return took.at(-1)
  }
  const returned = async (id: string) => {
    await eventually(async () =>
      expect(await rig.submission(id)).toMatchObject({
        dispatchState: 'rejected',
        rejection: { neverReachedAgent: true }
      })
    )
    return { took: took.length, starts }
  }
  return { rig, say, send, returned }
}

const MODES = ['ask', 'auto', 'full-access'] as const
const orders = MODES.flatMap((a) =>
  MODES.flatMap((b) => MODES.map((c) => [a, b, c] as const))
).filter(([a, b, c]) => a !== b && b !== c)

it.each(orders)('mode %s, then %s, then %s', async (...order) => {
  const { rig, say } = await chat()
  try {
    for (const mode of order) {
      expect(await say({ mode })).toMatchObject({ mode })
    }
  } finally {
    await rig.dispose()
  }
})

it('account', async () => {
  const { rig, say } = await chat()
  try {
    for (const account of ['b', 'a', 'b', 'c']) {
      expect(await say({ account })).toMatchObject({ account })
    }
  } finally {
    await rig.dispose()
  }
})

it('tools', async () => {
  const { rig, say } = await chat()
  try {
    for (const tools of ['two', 'one', 'three']) {
      expect(await say({ tools })).toMatchObject({ tools })
    }
  } finally {
    await rig.dispose()
  }
})

it('returns the message when no launch brings the picked mode', async () => {
  const { rig, say, send, returned } = await chat((picked) => ({ ...picked, mode: 'full-access' }))
  try {
    await say({ mode: 'full-access' })
    const after = await returned(await send({ mode: 'ask' }))
    expect(after.took).toBe(1)
    expect(after.starts).toBeLessThanOrEqual(4)
  } finally {
    await rig.dispose()
  }
})

it('returns the message when no launch brings the changed tools, without restarting for ever', async () => {
  const { rig, say, send, returned } = await chat((picked) => ({ ...picked, tools: 'one' }))
  try {
    await say({})
    const after = await returned(await send({ tools: 'two' }))
    expect(after.took).toBe(1)
    expect(after.starts).toBeLessThanOrEqual(8)
  } finally {
    await rig.dispose()
  }
})
