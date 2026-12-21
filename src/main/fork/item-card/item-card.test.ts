// An item moves the Linear card it links (BAD-1111): through the real item RPC handlers, the real items
// store and Orca's real Linear commands, down to the Linear client calls, which stand in for Linear.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BotItemsStore } from '../../bots/bot-items-store'
import { BOT_ITEMS_WRITE_METHODS } from '../../runtime/rpc/methods/bots-items-write-methods'
import type * as WriteSupport from '../../runtime/rpc/methods/bots-items-write-support'
import type * as TeamQueries from '../../linear/teams/linear-team-queries'
import type * as IssueMutations from '../../linear/issues/linear-issue-mutations'
import type * as IssueComments from '../../linear/issues/linear-issue-comments'
import { RuntimeLinearCommands } from '../../runtime/integrations/linear/runtime-linear-connection-commands'
import { forkItemCardStart } from '../worker-start-hooks/worker-start-method-hooks'

const BOT = { kind: 'bot', botId: 'b1', chatId: 'chat-1' } as const

const linear = vi.hoisted(() => ({
  card: { state: { name: 'In Progress', type: 'started' } as { name: string; type: string } },
  updates: [] as { issueId: string; stateId: unknown }[],
  comments: [] as string[],
  failUpdate: null as Error | null
}))

vi.mock('../../runtime/rpc/methods/bots-items-write-support', async (actual) => ({
  ...(await actual<typeof WriteSupport>()),
  writerOf: () => ({
    bot: { id: BOT.botId },
    actor: BOT,
    source: { kind: 'home' },
    sessionId: BOT.chatId
  }),
  writeResult: async (
    { runtime }: { runtime: { botItems: { store: () => { get: (uid: string) => unknown } } } },
    outcome: { uid: string; eventId: number | null; unchanged?: boolean }
  ) => ({
    item: await runtime.botItems.store().get(outcome.uid),
    eventId: outcome.eventId,
    ...(outcome.unchanged ? { unchanged: true } : {})
  })
}))
vi.mock('../../runtime/rpc/methods/bots-items-close-guard', () => ({
  checkBotItemCloseGuard: async () => ({})
}))
vi.mock('../../runtime/rpc/methods/bots-items-close-acts-for', () => ({
  closingChatActsFor: async () => undefined
}))
vi.mock('../../bots/bot-finished-chat-close', () => ({ closeFinishedBotChat: async () => {} }))

// The Linear client calls: what Linear itself answers.
vi.mock('../../linear/issues/context/read-issue-context', () => ({
  readLinearIssueContext: async (request: { input?: string }) => {
    const key = request.input ?? ''
    if (!/^ABC-\d+$/.test(key)) {
      throw new Error(`Linear issue ${key} was not found`)
    }
    return {
      issue: {
        id: `uuid-${key}`,
        identifier: key,
        title: 'Ship the thing',
        url: `https://linear.app/acme/issue/${key}/ship-the-thing`,
        state: linear.card.state,
        team: { id: 'team-1', name: 'Acme', key: 'ABC' },
        labels: []
      },
      meta: { resolved: { workspaceId: 'ws-1' } }
    }
  }
}))
vi.mock('../../linear/teams/linear-team-queries', async (actual) => ({
  ...(await actual<typeof TeamQueries>()),
  getTeamStatesOrThrow: async () => [
    { id: 's-todo', name: 'Todo', type: 'unstarted', color: '', position: 0 },
    { id: 's-shipped', name: 'Shipped', type: 'completed', color: '', position: 5 },
    { id: 's-done', name: 'Done', type: 'completed', color: '', position: 3 },
    { id: 's-dropped', name: 'Canceled', type: 'canceled', color: '', position: 6 }
  ]
}))
vi.mock('../../linear/issues/linear-issue-mutations', async (actual) => ({
  ...(await actual<typeof IssueMutations>()),
  updateIssueForAgent: async (issueId: string, fields: { stateId?: string }) => {
    if (linear.failUpdate) {
      throw linear.failUpdate
    }
    linear.updates.push({ issueId, stateId: fields.stateId })
    return { id: issueId, state: { id: fields.stateId } }
  }
}))
vi.mock('../../linear/issues/linear-issue-comments', async (actual) => ({
  ...(await actual<typeof IssueComments>()),
  addIssueCommentForAgent: async (
    _issueId: string,
    body: string,
    _ws: string,
    o: { id: string }
  ) => {
    linear.comments.push(body)
    return { id: o.id, url: `https://linear.app/acme/comment/${o.id}`, parentId: null, body }
  }
}))

function method(name: string) {
  return BOT_ITEMS_WRITE_METHODS.find((entry) => entry.name === name)!
}

function setup(options: { linear?: boolean } = {}) {
  const store = BotItemsStore.open(':memory:')
  const remote = new Proxy(store, {
    get: (target, prop) => {
      const value = Reflect.get(target, prop)
      return typeof value === 'function'
        ? async (...args: unknown[]) => value.apply(target, args)
        : value
    }
  })
  const commands = new RuntimeLinearCommands({
    runtimeAvailable: () => true,
    showTerminal: async () => {
      throw new Error('not used')
    },
    resolveWorkspaceSelector: async () => {
      throw new Error('not used')
    },
    listResolvedWorktrees: async () => [],
    setWorktreeMeta: () => {},
    emitClientEvent: () => {}
  })
  const loads = { count: 0 }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the item write handlers read only these runtime fields.
  const context = {
    runtime: {
      botItems: { store: () => remote },
      getOrchestrationDb: () => ({ getDispatchContextById: () => undefined }),
      bots: { list: () => [] },
      requireStore: () => ({ getSettings: () => ({}) }),
      getExternalConversationSeam: () => null,
      loadLinearCommands: async () => {
        loads.count += 1
        if (options.linear === false) {
          throw new Error('Linear is not connected')
        }
        return commands
      }
    }
  } as unknown as Parameters<(typeof BOT_ITEMS_WRITE_METHODS)[number]['handler']>[1]
  const add = (title: string) =>
    store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title,
        status: 'working',
        links: []
      },
      BOT
    )
  const call = (name: string, params: Record<string, unknown>) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each call passes that method's own params.
    method(name).handler(params as never, context) as Promise<Record<string, unknown>>
  return { store, add, call, context, loads }
}

beforeEach(() => {
  linear.card = { state: { name: 'In Progress', type: 'started' } }
  linear.updates = []
  linear.comments = []
  linear.failUpdate = null
})

describe('an item and the Linear card it links', () => {
  it('links a card by its key and moves it to the first completed state on done, with the last comment as proof', async () => {
    const { store, add, call } = setup()
    const { uid } = add('Ship the thing')
    await call('bots.items.link', { item: '1', refs: ['ABC-12'] })
    expect(store.links(uid).map(({ kind, ref }) => ({ kind, ref }))).toEqual([
      { kind: 'url', ref: 'https://linear.app/acme/issue/ABC-12' }
    ])
    await call('bots.items.comment', { item: '1', text: 'Merged as abc123; tests pass.' })

    const result = await call('bots.items.done', { item: '1' })

    expect(store.get(uid)?.status).toBe('done')
    expect(linear.updates).toEqual([{ issueId: 'uuid-ABC-12', stateId: 's-done' }])
    expect(linear.comments).toEqual([
      'Item 1 "Ship the thing" is done, so this card is done.\n\nMerged as abc123; tests pass.'
    ])
    expect(result.forkCards).toEqual(['Card ABC-12 moved to Done, with the proof as a comment.'])
    store.dispose()
  })

  it('keeps the card open until the last open item on it is done, and --note is the proof', async () => {
    const { store, add, call } = setup()
    add('Backend half')
    add('Frontend half')
    await call('bots.items.link', { item: '1', refs: ['ABC-7'] })
    // The same card by its full URL, slug and all.
    await call('bots.items.link', {
      item: '2',
      refs: ['https://linear.app/acme/issue/ABC-7/ship-the-thing']
    })

    const first = await call('bots.items.done', { item: '1', note: 'API is live.' })
    expect(linear.updates).toEqual([])
    expect(first.forkCards).toEqual(['Card ABC-7 stays open: item 2 still links it.'])
    expect(linear.comments).toEqual([
      'Item 1 "Backend half" is done. This card stays open for item 2.\n\nAPI is live.'
    ])

    const second = await call('bots.items.done', { item: '2', note: 'UI is live.' })
    expect(linear.updates).toEqual([{ issueId: 'uuid-ABC-7', stateId: 's-done' }])
    expect(second.forkCards).toEqual(['Card ABC-7 moved to Done, with the proof as a comment.'])
    store.dispose()
  })

  it('never moves or writes on a card someone already canceled', async () => {
    const { store, add, call } = setup()
    add('Ship the thing')
    await call('bots.items.link', { item: '1', refs: ['ABC-3'] })
    linear.card = { state: { name: 'Canceled', type: 'canceled' } }

    const result = await call('bots.items.set', { item: '1', status: 'done' })

    expect(linear.updates).toEqual([])
    expect(linear.comments).toEqual([])
    expect(result.forkCards).toEqual(['Card ABC-3 is already Canceled; left as it is.'])
    store.dispose()
  })

  it('closes the item when Linear refuses the move, and says plainly the card was not moved', async () => {
    const { store, add, call } = setup()
    const { uid } = add('Ship the thing')
    await call('bots.items.link', { item: '1', refs: ['ABC-4'] })
    linear.failUpdate = new Error('Linear refused the change')

    const result = await call('bots.items.done', { item: '1' })

    expect(store.get(uid)?.status).toBe('done')
    expect(linear.comments).toEqual([])
    expect(result.forkCards).toEqual([
      expect.stringMatching(
        /^The item is closed, but card ABC-4 was NOT moved: .+\. Move it in Linear\.$/
      )
    ])
    store.dispose()
  })

  it('posts a wait on the card once, not again for the same wait', async () => {
    const { store, add, call } = setup()
    add('Ship the thing')
    await call('bots.items.link', { item: '1', refs: ['ABC-5'] })
    const wait = (note: string) => call('bots.items.set', { item: '1', status: 'waiting', note })

    expect((await wait('CI on the release branch')).forkCards).toEqual([
      'Posted the wait on card ABC-5.'
    ])
    await call('bots.items.set', { item: '1', status: 'working' })
    expect((await wait('CI on the release branch')).forkCards).toBeUndefined()
    expect((await wait('A teammate review')).forkCards).toEqual(['Posted the wait on card ABC-5.'])

    expect(linear.comments).toEqual([
      'Item 1 "Ship the thing" is waiting: CI on the release branch',
      'Item 1 "Ship the thing" is waiting: A teammate review'
    ])
    expect(linear.updates).toEqual([])
    store.dispose()
  })

  it('leaves Linear alone for an item with no card, and refuses a key Linear cannot read', async () => {
    const { store, add, call, loads } = setup({ linear: false })
    const { uid } = add('Ship the thing')
    await call('bots.items.link', { item: '1', refs: ['notes-2', 'https://example.com/run'] })
    const result = await call('bots.items.done', { item: '1' })
    expect(result.forkCards).toBeUndefined()
    expect(loads.count).toBe(0)

    const { uid: other } = add('Another')
    await expect(call('bots.items.link', { item: '2', refs: ['ABC-6'] })).rejects.toThrow(
      /ABC-6 looks like a Linear card, but this computer's Linear could not read it .*Nothing was linked/
    )
    expect(store.links(other)).toEqual([])
    expect(
      store
        .links(uid)
        .map((link) => link.kind)
        .toSorted()
    ).toEqual(['file', 'url'])
    store.dispose()
  })

  it('links the card of a worker started with --item and --card to that item', async () => {
    const { store, add, context } = setup()
    const { uid } = add('Ship the thing')
    const start = forkItemCardStart(async () => ({ dispatchId: 'ctx_1', state: 'ready' }))

    const receipt = await start({ origin: 'bot-item:1', forkCard: 'ABC-9' }, context)

    expect(receipt).toMatchObject({ dispatchId: 'ctx_1', linkedCard: 'ABC-9' })
    expect(store.links(uid).map((link) => link.ref)).toEqual([
      'https://linear.app/acme/issue/ABC-9'
    ])
    store.dispose()
  })
})
