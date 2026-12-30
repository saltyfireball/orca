// BAD-2257: what a phone push hands to the push gateway.
import { expect, it } from 'vitest'
import { PushDispatcher } from '../../runtime/push/push-dispatcher'

// Made up, and put together at runtime so no secret scanner takes it for a real one.
const KEY = ['ghp', 'FAKE1'.repeat(8).slice(0, 36)].join('_')

it('takes a key out of a push, also one its length limit would cut', () => {
  const sent: { title: string; body: string }[] = []
  const pushRegistration = {
    registrationId: 'reg-1',
    tokenDigest: 'digest',
    filter: { onlyWhenDesktopAway: false },
    expiresAt: Number.MAX_SAFE_INTEGER
  }
  const dispatcher = new PushDispatcher({
    client: {
      send: async ({ notification }) => {
        sent.push(notification)
        return { ok: true, results: [{ registrationId: 'reg-1', status: 'queued' }] }
      }
    },
    registry: {
      listDevices: () => [{ deviceId: 'phone-1', pushRegistration }],
      setPushRegistration: () => true
    }
  })
  dispatcher.start()
  dispatcher.enqueue({
    type: 'notification',
    source: 'agent-task-complete',
    agentState: 'done',
    notificationEpoch: 'e',
    notificationSeq: 1,
    title: `Rotate ${KEY}`,
    body: `${'Done. '.repeat(27)}${KEY}`
  })
  dispatcher.stop()
  expect(sent).toHaveLength(1)
  expect(sent[0]?.title).toBe('Rotate [GitHub token removed]')
  expect(sent[0]?.body).not.toContain('ghp_')
})
