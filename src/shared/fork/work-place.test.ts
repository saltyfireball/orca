import { describe, expect, it } from 'vitest'
import { makeTestBotItem } from '../bots/items/bot-item.test-fixture'
import type { BotItemLinkView, BotItemWorkerState } from '../bots/items/bot-items'
import { BotChatTreeReadSchema } from '../bots/chat-tree/bot-chat-tree-schema'
import {
  forkBranchCardKey,
  forkCardKeyOf,
  forkChatTitleTells,
  forkItemRowPlaced,
  forkItemWorkPlaces,
  forkSidebarChatTells,
  forkWorkLinkTarget,
  forkWorkMentions
} from './work-place'

function worker(
  ref: string,
  state: BotItemWorkerState,
  startedAt: number,
  extra: Partial<Extract<BotItemLinkView, { kind: 'dispatch' }>> = {}
): BotItemLinkView {
  return {
    kind: 'dispatch',
    ref,
    latest: null,
    title: ref,
    state,
    host: null,
    startedAt,
    settledAt: null,
    report: null,
    pr: null,
    ...extra
  }
}

describe('forkItemWorkPlaces', () => {
  const links: BotItemLinkView[] = [
    worker('ctx_old', 'completed', 1),
    worker('ctx_live', 'working', 2),
    worker('ctx_new', 'failed', 3),
    worker('ctx_follow', 'working', 4, { latest: 'ctx_live' }),
    worker('ctx_never', 'failed', 5, { neverStarted: true }),
    { kind: 'url', ref: 'https://example.com' }
  ]

  it("names an In progress item's workers once per chain, live first then newest", () => {
    const item = makeTestBotItem(1, { status: 'working', links })
    expect(forkItemWorkPlaces(item).map((link) => link.ref)).toEqual([
      'ctx_live',
      'ctx_new',
      'ctx_old'
    ])
  })

  it('names only live workers for other open items, and none for closed ones', () => {
    expect(
      forkItemWorkPlaces(makeTestBotItem(1, { status: 'needs_you', links })).map((l) => l.ref)
    ).toEqual(['ctx_live'])
    expect(forkItemWorkPlaces(makeTestBotItem(1, { status: 'done', links }))).toEqual([])
  })

  it('makes a list row two lines tall exactly when it names a chat or a worker', () => {
    const working = makeTestBotItem(1, { status: 'working', links })
    const bare = makeTestBotItem(2, { status: 'working', links: [] })
    expect(forkItemRowPlaced(null)(working)).toBe(true)
    expect(forkItemRowPlaced(null)(bare)).toBe(false)
    const named = (): boolean => true
    expect(forkItemRowPlaced(named)(bare)).toBe(true)
    expect(forkItemRowPlaced(named)).toBe(forkItemRowPlaced(named))
  })
})

describe('work links', () => {
  it('reads dispatch, Orca session and chat link targets, and nothing else', () => {
    expect(forkWorkLinkTarget('dispatch:ctx_1a2b')).toEqual({ kind: 'dispatch', id: 'ctx_1a2b' })
    expect(forkWorkLinkTarget('orca_session_id:abc-1')).toEqual({ kind: 'chat', id: 'abc-1' })
    expect(forkWorkLinkTarget('chat:abc-1')).toEqual({ kind: 'chat', id: 'abc-1' })
    expect(forkWorkLinkTarget('https://example.com')).toBeNull()
    expect(forkWorkLinkTarget('dispatch:')).toBeNull()
    expect(forkWorkLinkTarget('dispatch:a b')).toBeNull()
  })

  it('finds Dispatch and chat ids in words, not inside other words or paths', () => {
    const text =
      'Started dispatch:ctx_0011aabb, then ctx_ffee0011; see orca_session_id:5f2c-aa. ' +
      'Not /tmp/ctx_0011aabb, xctx_0011aabb, ctx_zz or ctx_0011aabb-extra.'
    expect(forkWorkMentions(text).map((m) => [text.slice(m.start, m.end), m.target])).toEqual([
      ['dispatch:ctx_0011aabb', { kind: 'dispatch', id: 'ctx_0011aabb' }],
      ['ctx_ffee0011', { kind: 'dispatch', id: 'ctx_ffee0011' }],
      ['orca_session_id:5f2c-aa', { kind: 'chat', id: '5f2c-aa' }]
    ])
  })
})

describe('chat title tells', () => {
  it('tells only chats that share a title: the card first, then the last ask', () => {
    const tells = forkSidebarChatTells([
      {
        chatId: 'a',
        origin: 'side',
        title: 'Relay (service on build-box)',
        asked: 'File ABC-12 please'
      },
      {
        chatId: 'b',
        origin: 'side',
        title: 'relay (service on build-box) ',
        asked: 'Check the deploy log'
      },
      { chatId: 'c', origin: 'side', title: 'Relay (service on build-box)', preview: 'Done.' },
      { chatId: 'd', origin: 'side', title: 'Fix the header' },
      { chatId: 'h', origin: 'home', title: 'Relay (service on build-box)', asked: 'XYZ-9' }
    ])
    expect([...tells]).toEqual([
      ['a', 'ABC-12'],
      ['b', 'Check the deploy log'],
      ['c', 'Done.']
    ])
  })

  it('leaves a shared title with nothing to tell untold', () => {
    expect(
      forkChatTitleTells([
        { chatId: 'a', title: 'New chat' },
        { chatId: 'b', title: 'New chat' }
      ]).size
    ).toBe(0)
  })

  it('reads a card key as a whole word, and from the start of a branch', () => {
    expect(forkCardKeyOf(null, 'about ABC-1471-show-work')).toBe('ABC-1471')
    expect(forkCardKeyOf('x-ABC-12', 'ABC-12x', 'nothing')).toBeNull()
    expect(forkBranchCardKey('someone/abc-1471-show-work')).toBe('ABC-1471')
    expect(forkBranchCardKey('XYZ-9')).toBe('XYZ-9')
    expect(forkBranchCardKey('someone/fix-header')).toBeNull()
  })

  it('keeps the last ask across the chat tree wire', () => {
    const read = BotChatTreeReadSchema.parse({
      chats: [
        {
          chatId: 'a',
          title: 'Relay',
          origin: 'side',
          live: 'idle',
          lastActiveAt: 1,
          unread: false,
          closed: false,
          asked: 'File ABC-12',
          running: [],
          runningTotal: 0,
          finished: [],
          finishedTotal: 0,
          failedTotal: 0
        }
      ],
      workspaceChats: {}
    })
    expect(read.chats[0]?.asked).toBe('File ABC-12')
  })
})
