// BAD-2184: a message that waited too long for its computer asks before it is sent. Through the real
// queue hook, its caption row and the saved drafts, with only the row's drawing and storage faked.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MobileNativeChatInputLockReason } from '../../session/native-chat/MobileNativeChatView'
import { closeMobileNativeChatTabDraft } from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import { loadMobileNativeChatDrafts } from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-persistence'
import {
  useMobileNativeChatOfflineQueue,
  type MobileNativeChatOfflineQueue as Queue
} from '../../session/native-chat/composer/delivery/use-mobile-native-chat-offline-sends'
import { MobileNativeChatOfflineQueue } from '../../session/native-chat/input/queued-messages/MobileNativeChatOfflineQueue'

type Card = { text: string; hold: string | null; caption: string | null }
const drawn = vi.hoisted((): { cards: Card[] } => ({ cards: [] }))

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } = await import('../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})
vi.mock('react-native', () => ({ Alert: { alert: () => {} }, Platform: { OS: 'ios' } }))
vi.mock('lucide-react-native', () => ({ Copy: () => null }))
vi.mock('../../platform/clipboard/clipboard', () => ({ useClipboardWriter: () => ({}) }))
vi.mock('../../session/native-chat/input/queued-messages/MobileNativeChatQueuedMessages', () => ({
  MobileNativeChatQueuedMessages: ({ cards }: { cards: Card[] }) => {
    drawn.cards = cards
    return null
  }
}))

const MINUTE = 60_000
const HOUR = 60 * MINUTE
let worktree = 0
let renderer: ReactTestRenderer | null = null
let queue: Queue | null = null
let sent: string[] = []

const scope = (): string => `host\0age-${worktree}\0tab`

function Chat({ lock }: { lock: MobileNativeChatInputLockReason | null }) {
  queue = useMobileNativeChatOfflineQueue({
    scope: scope(),
    inputLockReason: lock,
    held: false,
    send: async (text) => (sent.push(text), true)
  })
  drawn.cards = []
  return createElement(MobileNativeChatOfflineQueue, { queue, sessionId: null })
}

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

async function show(lock: MobileNativeChatInputLockReason | null): Promise<void> {
  await act(async () => {
    const chat = createElement(Chat, { lock })
    if (renderer) {
      renderer.update(chat)
    } else {
      renderer = create(chat)
    }
  })
  // The lock settles on a timer before the queue goes.
  await pass(5000)
}

const offline = (): Promise<void> => show('disconnected')
const online = (): Promise<void> => show(null)
const write = (text: string) => act(async () => void (await queue!.send(text)))
const captions = (): (string | null)[] => drawn.cards.map((card) => card.caption)

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 2, 10, 22, 15) })
  worktree += 1
  sent = []
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  closeMobileNativeChatTabDraft(scope())
  vi.useRealTimers()
})

it('sends messages written within the limit by themselves, in order', async () => {
  await offline()
  await write('first')
  await write('second')
  await pass(29 * MINUTE)
  await online()
  expect(sent).toEqual(['first', 'second'])
})

it('holds an old message for a tap, says when it was written, and keeps a newer one behind it', async () => {
  await offline()
  await write('old')
  await pass(10 * HOUR)
  await write('new')
  await online()
  expect(sent).toEqual([])
  expect(captions()).toEqual([
    expect.stringMatching(/^Written yesterday, 10:15\sPM — tap Send to send it$/),
    'Waiting — a message ahead needs attention'
  ])

  await act(async () => void (await queue!.sendNow(queue!.sends[0]!.id)))
  expect(sent).toEqual(['old', 'new'])
})

it('sends everything that waits after one tap on the paused queue', async () => {
  await offline()
  await write('old')
  await write('also old')
  await pass(2 * HOUR)
  await online()
  expect(sent).toEqual([])
  await act(async () => void (await queue!.resume()))
  expect(sent).toEqual(['old', 'also old'])
})

it.each([
  { change: 'back to when it was written', by: -2 * HOUR },
  { change: 'back past when it was written', by: -5 * HOUR },
  { change: 'ahead', by: 24 * HOUR }
])('never sends an old message by itself with the clock set $change', async ({ by }) => {
  await offline()
  await write('old')
  await pass(2 * HOUR)
  vi.setSystemTime(Date.now() + by)
  await online()
  expect(sent).toEqual([])
  expect(queue!.sends[0]?.paused).toBe('old')
})

it('keeps the time over an app restart', async () => {
  await offline()
  await write('kept')
  const stored = await vi.waitFor(async () => {
    const raw = await AsyncStorage.getItem(`orca:terminalDrafts:host:age-${worktree}`)
    expect(raw).toContain('kept')
    return raw!
  })
  // A restart: only what was saved is left, here under a workspace this run has not loaded.
  act(() => renderer!.unmount())
  renderer = null
  closeMobileNativeChatTabDraft(scope())
  worktree += 1
  await AsyncStorage.setItem(`orca:terminalDrafts:host:age-${worktree}`, stored)
  vi.setSystemTime(Date.now() + 10 * HOUR)
  await loadMobileNativeChatDrafts('host', `age-${worktree}`)
  await online()
  expect(sent).toEqual([])
  expect(captions()).toEqual([
    expect.stringMatching(/^Written yesterday, 10:15\sPM, not sent before Orca closed$/)
  ])
})
