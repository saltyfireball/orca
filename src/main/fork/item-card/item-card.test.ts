// An item moves the Linear card it links (BAD-1111): through the real item RPC handlers, the real items
// store and Orca's real Linear commands, down to the Linear client calls, which stand in for Linear.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BotItemsStore } from '../../bots/items/bot-items-store'
import { BOT_ITEMS_WRITE_METHODS } from '../../runtime/rpc/methods/bots/items/write-methods'
import type * as WriteSupport from '../../runtime/rpc/methods/bots/items/write-support'
import type * as TeamQueries from '../../linear/teams/linear-team-queries'
import type * as IssueMutations from '../../linear/issues/linear-issue-mutations'
import type * as IssueComments from '../../linear/issues/linear-issue-comments'
import { createRuntimeLinearCommands } from '../../runtime/integrations/linear/runtime-linear-commands'
import { forkItemCardStart } from '../worker-start-hooks/worker-start-method-hooks'
import type { BotWriteTurn } from '../../bots/access/bot-owner-writes'
import { BOT_ITEMS_OWNER_METHODS } from '../../runtime/rpc/methods/bots/items/owner-methods'
import type * as OwnerPerson from '../../runtime/rpc/methods/bots/items/owner-person'
import { itemCardLinesOf } from '../../../shared/fork/item-card'
import { withFlatParts } from '../flat-runtime.test-fixture'

const BOT = { kind: 'bot', botId: 'b1', chatId: 'chat-1' } as const

const linear = vi.hoisted(() => ({
  card: { state: { name: 'In Progress', type: 'started' } as { name: string; type: string } },
  updates: [] as { issueId: string; stateId: unknown }[],
  comments: [] as string[],
  failUpdate: null as Error | null,
  // BAD-2035: the organization a bare key resolves in, and the ones this computer has connected.
  org: 'acme',
  connected: ['acme', 'globex']
}))

// Where the bot's turn started (BAD-2035): a Linear mention's issue, which `item add` links.
const started = vi.hoisted(() => ({ url: null as string | null }))
vi.mock('../../runtime/rpc/methods/orchestration/messaging/bot-turn-origin', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  readBotTurnStart: async () => ({
    place: started.url ? { source: 'linear', placeId: 'x', url: started.url } : null,
    actsFor: null,
    slackOrigin: null
  })
}))

// Who is at the Items panel (BAD-2034): the owner, or a teammate on a shared bot.
const panel = vi.hoisted(() => ({
  person: undefined as { accountId: string; name: string } | undefined
}))
vi.mock('../../runtime/rpc/methods/bots/items/owner-person', async (actual) => ({
  ...(await actual<typeof OwnerPerson>()),
  ownerActor: () => ({ kind: 'owner', ...(panel.person ? { person: panel.person } : {}) })
}))

// The bot's turn as Orca recorded it (BAD-2033): who asked, and the place that woke the run.
const turn = vi.hoisted(() => ({ current: null as BotWriteTurn | null }))
vi.mock('../../runtime/rpc/methods/bots/access/write-turn', () => ({
  readBotWriteTurn: async () => turn.current
}))

function turnOf(
  askers: BotWriteTurn['turn']['askers'],
  wokenAt: BotWriteTurn['turn']['wokenAt'] = null
): BotWriteTurn {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the comment rules read only askers, wokenAt and the typed-by marks.
  const acting = { askers, askedBy: askers, wokenAt } as unknown as BotWriteTurn['turn']
  return { bot: { name: 'Scout' }, turn: acting, inConversation: true }
}

vi.mock('../../runtime/rpc/methods/bots/items/write-support', async (actual) => ({
  ...(await actual<typeof WriteSupport>()),
  writerOf: () => ({
    bot: { id: BOT.botId },
    actor: BOT,
    source: { kind: 'home' },
    sessionId: BOT.chatId
  }),
  writeResult: async (
    {
      runtime
    }: {
      runtime: {
        parts: { bots: { botItems: { store: () => { get: (uid: string) => unknown } } } }
      }
    },
    outcome: { uid: string; eventId: number | null; unchanged?: boolean }
  ) => {
    const record = (await runtime.parts.bots.botItems.store().get(outcome.uid)) as {
      ownerBotId: string
    }
    return {
      // The item as the client sees it: its bot under `owner`.
      item: { ...record, owner: { botId: record.ownerBotId } },
      eventId: outcome.eventId,
      ...(outcome.unchanged ? { unchanged: true } : {})
    }
  }
}))
vi.mock('../../runtime/rpc/methods/bots/items/close-guard', () => ({
  checkBotItemCloseGuard: async () => ({})
}))
vi.mock('../../runtime/rpc/methods/bots/items/close-acts-for', () => ({
  closingChatActsFor: async () => undefined
}))
vi.mock('../../bots/chats/bot-finished-chat-close', () => ({
  closeFinishedBotChat: async () => {}
}))

// The Linear client calls: what Linear itself answers.
vi.mock('../../linear/issues/context/read-issue-context', () => ({
  readLinearIssueContext: async (request: { input?: string }) => {
    const input = request.input ?? ''
    // A card's URL names its organization, which must be connected; a bare key resolves in `org`.
    const url = /^https:\/\/linear\.app\/([^/]+)\/issue\/([^/]+)/.exec(input)
    const org = url ? url[1]! : linear.org
    const key = url ? url[2]! : input
    if (!linear.connected.includes(org)) {
      throw new Error(`Linear organization ${org} is not connected.`)
    }
    if (!/^ABC-\d+$/.test(key)) {
      throw new Error(`Linear issue ${key} was not found`)
    }
    return {
      issue: {
        id: org === 'acme' ? `uuid-${key}` : `uuid-${org}-${key}`,
        identifier: key,
        title: 'Ship the thing',
        url: `https://linear.app/${org}/issue/${key}/ship-the-thing`,
        state: linear.card.state,
        team: { id: 'team-1', name: 'Acme', key: 'ABC' },
        labels: []
      },
      meta: { resolved: { workspaceId: `ws-${org}` } }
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
  const commands = createRuntimeLinearCommands({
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
    runtime: withFlatParts({
      botItems: { store: () => remote, changed: () => {}, sendOwedMail: async () => {} },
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
    })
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
  // The owner's Items panel, on the desktop or the phone: the same `bots.items.owner.status` call.
  const status = (items: string[], to: string, note?: string) =>
    BOT_ITEMS_OWNER_METHODS.find((entry) => entry.name === 'bots.items.owner.status')!.handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the owner status params.
      { botId: BOT.botId, items, status: to, ...(note ? { note } : {}) } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the same runtime fields.
      context as never
    ) as Promise<Record<string, unknown>>
  return { store, add, call, status, context, loads }
}

beforeEach(() => {
  linear.card = { state: { name: 'In Progress', type: 'started' } }
  linear.updates = []
  linear.comments = []
  linear.failUpdate = null
  linear.org = 'acme'
  linear.connected = ['acme', 'globex']
  turn.current = null
  started.url = null
  panel.person = undefined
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
    await call('bots.items.link', { item: '2', refs: ['ABC-7'] })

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

  it("never posts the owner's or a teammate's comment as proof: only the item's own bot speaks for it", async () => {
    const { store, add, call } = setup()
    const { uid } = add('Ship the thing')
    await call('bots.items.link', { item: '1', refs: ['ABC-21'] })
    await call('bots.items.comment', { item: '1', text: 'Merged; the release note is drafted.' })
    store.ownerComment(uid, 'Private: the launch date is the 14th.', { kind: 'owner' })
    // A teammate on a shared bot, from their own panel.
    const person = { accountId: 'acct-7', name: 'Robin' }
    store.ownerComment(uid, 'Ship it after my demo.', { kind: 'owner', person })

    await call('bots.items.done', { item: '1' })

    expect(linear.comments).toEqual([
      'Item 1 "Ship the thing" is done, so this card is done.\n\nMerged; the release note is drafted.'
    ])

    // With no comment from its bot, the close posts its plain line alone.
    const { uid: other } = add('Another')
    await call('bots.items.link', { item: '2', refs: ['ABC-22'] })
    store.ownerComment(other, 'Only for the bot: the key is in the vault.', { kind: 'owner' })
    await call('bots.items.done', { item: '2' })
    expect(linear.comments.at(-1)).toBe('Item 2 "Another" is done, so this card is done.')
    store.dispose()
  })

  it('names the teammate who asked for the close on the card, and not the owner', async () => {
    const { store, add, call } = setup()
    add('Ship the thing')
    add('Wait on review')
    await call('bots.items.link', { item: '1', refs: ['ABC-23'] })
    await call('bots.items.link', { item: '2', refs: ['ABC-24'] })
    const robin = {
      kind: 'person' as const,
      source: 'slack' as const,
      userId: 'U7',
      name: 'Robin',
      workspaceId: null,
      role: 'member' as const
    }
    turn.current = turnOf([robin])

    await call('bots.items.done', { item: '1', note: 'Shipped in 2.4.' })
    await call('bots.items.set', { item: '2', status: 'waiting', note: 'A design review' })

    expect(linear.comments).toEqual([
      'Item 1 "Ship the thing" is done, so this card is done.\n\nShipped in 2.4.\n\nasked by Robin via Scout',
      'Item 2 "Wait on review" is waiting: A design review\n\nasked by Robin via Scout'
    ])

    turn.current = turnOf([{ kind: 'owner' }])
    add('Owner asked')
    await call('bots.items.link', { item: '3', refs: ['ABC-25'] })
    await call('bots.items.done', { item: '3', note: 'Done.' })
    expect(linear.comments.at(-1)).toBe(
      'Item 3 "Owner asked" is done, so this card is done.\n\nDone.'
    )
    store.dispose()
  })

  it('posts nothing on the card that woke the run, and still moves it', async () => {
    const { store, add, call } = setup()
    add('Ship the thing')
    add('Wait here')
    await call('bots.items.link', { item: '1', refs: ['ABC-26'] })
    await call('bots.items.link', { item: '2', refs: ['ABC-26'] })
    turn.current = turnOf([{ kind: 'owner' }], { source: 'linear', placeId: 'abc-26' })

    const waited = await call('bots.items.set', { item: '2', status: 'waiting', note: 'CI' })
    expect(waited.forkCards).toEqual([
      'The wait was not posted on card ABC-26: this run was woken on it, so your reply there (orca bot reply) says it.'
    ])
    await call('bots.items.set', { item: '2', status: 'done' })
    const done = await call('bots.items.done', { item: '1', note: 'Shipped.' })

    expect(linear.comments).toEqual([])
    expect(linear.updates).toEqual([{ issueId: 'uuid-ABC-26', stateId: 's-done' }])
    expect(done.forkCards).toEqual([
      'Card ABC-26 moved to Done; nothing was posted on it: this run was woken on it, so your reply there (orca bot reply) says it.'
    ])
    store.dispose()
  })

  it('leaves a reference link and the issue a mention started from alone on done', async () => {
    const { store, add, call } = setup()
    add('Read the spec')
    // Linked as it is, for reference: not the item's card.
    await call('bots.items.link', {
      item: '1',
      refs: ['https://linear.app/acme/issue/ABC-40/the-spec']
    })
    expect((await call('bots.items.done', { item: '1' })).forkCards).toBeUndefined()

    // An item a Linear mention started links that issue by itself; its card is the key it names.
    started.url = 'https://linear.app/acme/issue/ABC-41/asked-here'
    const made = await call('bots.items.add', { title: 'Fix it', links: ['ABC-42'] })
    const uid = (made.item as { uid: string }).uid
    expect(
      store
        .links(uid)
        .map((link) => link.ref)
        .toSorted()
    ).toEqual([
      'https://linear.app/acme/issue/ABC-41/asked-here',
      'https://linear.app/acme/issue/ABC-42'
    ])
    const done = await call('bots.items.done', { item: '2', note: 'Fixed.' })

    expect(done.forkCards).toEqual(['Card ABC-42 moved to Done, with the proof as a comment.'])
    expect(linear.updates).toEqual([{ issueId: 'uuid-ABC-42', stateId: 's-done' }])
    expect(linear.comments).toHaveLength(1)
    store.dispose()
  })

  it('moves nothing on a card whose organization is no longer connected, and says so', async () => {
    const { store, add, call } = setup()
    add('Ship the thing')
    linear.org = 'globex'
    await call('bots.items.link', { item: '1', refs: ['ABC-43'] })
    linear.org = 'acme'
    linear.connected = ['acme']

    const result = await call('bots.items.done', { item: '1' })

    // The same key in the connected workspace is a different card, never moved in its place.
    expect(linear.updates).toEqual([])
    expect(linear.comments).toEqual([])
    expect(result.forkCards).toEqual([
      'The item is closed, but card ABC-43 was NOT moved: Linear organization globex is not connected. Move it in Linear.'
    ])
    store.dispose()
  })

  it('does not let a card with the same key in another workspace hold this one open', async () => {
    const { store, add, call } = setup()
    add('Acme half')
    add('Globex half')
    await call('bots.items.link', { item: '1', refs: ['ABC-44'] })
    linear.org = 'globex'
    await call('bots.items.link', { item: '2', refs: ['ABC-44'] })

    const result = await call('bots.items.done', { item: '1', note: 'Shipped.' })

    expect(result.forkCards).toEqual(['Card ABC-44 moved to Done, with the proof as a comment.'])
    expect(linear.updates).toEqual([{ issueId: 'uuid-ABC-44', stateId: 's-done' }])
    store.dispose()
  })

  it('moves the card when the owner marks the item Done from the Items panel or the phone', async () => {
    const { store, add, call, status } = setup()
    const { uid } = add('Ship the thing')
    await call('bots.items.link', { item: '1', refs: ['ABC-50'] })
    await call('bots.items.comment', { item: '1', text: 'Merged; tests pass.' })
    store.ownerComment(uid, 'Looks good, thanks.', { kind: 'owner' })

    const answer = await status(['1'], 'done')

    expect(store.get(uid)?.status).toBe('done')
    expect(linear.updates).toEqual([{ issueId: 'uuid-ABC-50', stateId: 's-done' }])
    // The bot's proof, never the owner's own words.
    expect(linear.comments).toEqual([
      'Item 1 "Ship the thing" is done, so this card is done.\n\nMerged; tests pass.'
    ])
    expect(itemCardLinesOf(answer)).toEqual([
      'Card ABC-50 moved to Done, with the proof as a comment.'
    ])
    // Done again changes nothing, so nothing more goes to Linear.
    expect(itemCardLinesOf(await status(['1'], 'done'))).toEqual([])
    expect(linear.comments).toHaveLength(1)
    store.dispose()
  })

  // BAD-2069: an owner closing many items at once must not read the bots database once an item.
  it('reads the cards of all the items the owner closes in one store call', async () => {
    const { store, add, call, status } = setup()
    add('First')
    add('Second')
    await call('bots.items.link', { item: '1', refs: ['ABC-54'] })
    await call('bots.items.link', { item: '2', refs: ['ABC-55'] })
    const read = vi.spyOn(store, 'forkItemCards')
    await status(['1', '2'], 'done')
    expect(linear.updates.map(({ issueId }) => issueId)).toEqual(['uuid-ABC-54', 'uuid-ABC-55'])
    expect(read).toHaveBeenCalledTimes(1)
    store.dispose()
  })

  it("posts the owner's Waiting reason once, and keeps a card another open item has", async () => {
    const { store, add, call, status } = setup()
    add('Backend half')
    add('Frontend half')
    await call('bots.items.link', { item: '1', refs: ['ABC-51'] })
    await call('bots.items.link', { item: '2', refs: ['ABC-51'] })

    expect(itemCardLinesOf(await status(['1'], 'waiting', 'The vendor reply'))).toEqual([
      'Posted the wait on card ABC-51.'
    ])
    await status(['1'], 'working')
    expect(itemCardLinesOf(await status(['1'], 'waiting', 'The vendor reply'))).toEqual([])

    const done = await status(['2'], 'done')
    expect(linear.updates).toEqual([])
    expect(itemCardLinesOf(done)).toEqual(['Card ABC-51 stays open: item 1 still links it.'])
    expect(linear.comments).toEqual([
      'Item 1 "Backend half" is waiting: The vendor reply',
      'Item 2 "Frontend half" is done. This card stays open for item 1.'
    ])
    store.dispose()
  })

  it("tells the owner when the card could not be moved, and leaves a teammate's close off the card", async () => {
    const { store, add, call, status } = setup()
    const { uid } = add('Ship the thing')
    add('Shared work')
    await call('bots.items.link', { item: '1', refs: ['ABC-52'] })
    await call('bots.items.link', { item: '2', refs: ['ABC-53'] })
    linear.failUpdate = new Error('Linear refused the change')

    const failed = await status(['1'], 'done')
    expect(store.get(uid)?.status).toBe('done')
    expect(itemCardLinesOf(failed)).toEqual([
      expect.stringMatching(
        /^The item is closed, but card ABC-52 was NOT moved: .+\. Move it in Linear\.$/
      )
    ])

    linear.failUpdate = null
    panel.person = { accountId: 'acct-7', name: 'Robin' }
    const teammate = await status(['2'], 'done')
    expect(linear.updates).toEqual([])
    expect(linear.comments).toEqual([])
    expect(itemCardLinesOf(teammate)).toEqual([
      "Item 2's card was left as it is: only the bot's owner moves it from here."
    ])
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
