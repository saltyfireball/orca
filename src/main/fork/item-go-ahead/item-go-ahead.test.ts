// BAD-1873: a reversible ask goes ahead with its recommended answers after its time, through the real
// items store (the bots DB worker's one call per pass) with a fake clock: `now` is passed in.
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { botItemEventId } from '../../../shared/bots/items/bot-items'
import { forkSettingNeedsPerson } from '../../../shared/fork/settings-catalog/settings-access'
import SyncDatabase from '../../sqlite/sync-database'
import { ensureKeptWaitingAsks } from '../../bots/items/bot-item-waiting-ask-keep'
import type { BotItemBotActor, BotItemOwnerActor } from '../../bots/items/bot-items-input'
import { botItemChangeMail } from '../../bots/items/bot-items-mail-text'
import { migrateBotItems } from '../../bots/items/bot-items-schema'
import { BotItemsStore } from '../../bots/items/bot-items-store'
import { BotItemsOwner } from '../../bots/items/bot-items-owner'
import { itemGoAheadTick } from './item-go-ahead-tick'
import { parseArgs } from '../../../cli/arguments/args'
import { botItemAskFromFlags, botItemAskParams } from '../../../cli/bots/bot-item-ask-flags'
import { BOT_ITEM_ASK_BOOLEAN_FLAGS, BOT_ITEM_COMMAND_SPECS } from '../../../cli/specs/bot-items'

const T0 = 1_800_000_000_000
const MIN = 60_000
const AGENT: BotItemBotActor = { kind: 'bot', botId: 'helper', chatId: 'chat-1' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const NAME_ASK = 'Call the new page Overview?'
const OPTIONS = [{ label: 'Overview' }, { label: 'Summary' }]

const stores: BotItemsStore[] = []
afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

type Question = {
  prompt: string
  options: { label: string }[]
  recommended?: number
  reversible?: boolean
  step?: string
}

function setup() {
  const db = new SyncDatabase(':memory:')
  migrateBotItems(db)
  ensureKeptWaitingAsks(db)
  const store = new BotItemsStore(db, false)
  stores.push(store)
  const { uid } = store.add(
    {
      ownerBotId: AGENT.botId,
      chatId: AGENT.chatId,
      source: { kind: 'home', title: null },
      title: 'Add the page',
      status: 'working',
      links: []
    },
    AGENT,
    T0
  )
  const ask = (questions: Question[], extra: { goAheadMinutes?: number } = {}): number => {
    store.set(uid, { status: 'needs_you', ask: { ...extra, questions } }, AGENT, T0)
    return store.get(uid)!.questionEvent!
  }
  const reversible = (recommended = 0): Question => ({
    prompt: NAME_ASK,
    options: OPTIONS,
    recommended,
    reversible: true,
    step: 'local-edit'
  })
  /** What another build, without the write check, could have stored as the ask. */
  const storeAskAs = (askId: number, questions: Question[]): void => {
    const data = JSON.parse(
      String(db.prepare('SELECT data FROM item_events WHERE id = ?').get(askId)!.data)
    ) as { ask: { questions: Question[] } }
    data.ask.questions = questions
    db.prepare('UPDATE item_events SET data = ? WHERE id = ?').run(JSON.stringify(data), askId)
  }
  const sweep = (now: number, minutes = 30) => store.forkGoAheadDue(now, minutes, [AGENT.botId])
  const comments = () =>
    store
      .events(uid, 0, 200)
      .filter((event) => event.kind === 'commented' && event.actor.kind === 'owner')
  return { db, store, uid, ask, reversible, storeAskAs, sweep, comments }
}

describe('a reversible ask goes ahead after its time', () => {
  it('answers with the recommended option once the time runs out, not before', () => {
    const { store, uid, ask, reversible, sweep, comments } = setup()
    const askId = ask([reversible(1)])
    expect(sweep(T0 + 30 * MIN - 1)).toEqual([])
    expect(store.get(uid)?.status).toBe('needs_you')
    expect(sweep(T0 + 30 * MIN)).toEqual([{ uid, ownerBotId: AGENT.botId, chatId: AGENT.chatId }])
    expect(store.get(uid)?.status).toBe('working')
    const [answer] = comments()
    expect(answer?.data).toMatchObject({
      text: 'Summary',
      answers: botItemEventId(askId),
      requestId: `fork-go-ahead:${askId}:30`
    })
    // A second pass finds nothing left to answer.
    expect(sweep(T0 + 60 * MIN)).toEqual([])
    expect(comments()).toHaveLength(1)
  })

  it("uses the ask's own time over the owner's default", () => {
    const { store, uid, ask, reversible, sweep } = setup()
    ask([reversible()], { goAheadMinutes: 90 })
    expect(sweep(T0 + 89 * MIN)).toEqual([])
    expect(sweep(T0 + 90 * MIN)).toHaveLength(1)
    expect(store.get(uid)?.status).toBe('working')
  })

  it('answers every question of the ask, one line each', () => {
    const { ask, sweep, comments } = setup()
    ask([
      { prompt: NAME_ASK, options: OPTIONS, recommended: 0, reversible: true, step: 'wording' },
      {
        prompt: 'Put it first in the menu?',
        options: [{ label: 'Yes' }, { label: 'No' }],
        recommended: 1,
        reversible: true,
        step: 'local-edit'
      }
    ])
    sweep(T0 + 30 * MIN)
    expect(comments()[0]?.data.text).toBe(`${NAME_ASK} → Overview\nPut it first in the menu? → No`)
  })

  it('records it as taken by default and lists it, and tells the agent nobody chose it', () => {
    const { store, uid, ask, reversible, sweep } = setup()
    ask([reversible()])
    sweep(T0 + 30 * MIN)
    const taken = store.forkGoAheadTaken([AGENT.botId], T0 + 31 * MIN)
    expect(taken).toEqual([
      expect.objectContaining({
        uid,
        number: store.get(uid)!.number,
        answer: 'Overview',
        minutes: 30,
        at: T0 + 30 * MIN,
        replacedBy: null
      })
    ])
    const mail = botItemChangeMail(
      store.owedMail(0).mails.at(-1)!.changes,
      botWorkChoiceTexts(BOT_WORK_CHOICE_DEFAULTS)
    )!
    expect(mail.subject).toContain('Orca')
    expect(mail.body).toContain('nobody answered within 30 minutes')
  })
})

describe('the command line', () => {
  it('reads --reversible per question and --go-ahead-after for the ask, and the store goes ahead on it', () => {
    const argv = [
      'bot',
      'item',
      'set',
      '7',
      '--status',
      'needs-you',
      '--ask',
      NAME_ASK,
      '--option',
      'Overview',
      '--option',
      'Summary',
      '--recommended',
      '2',
      '--reversible',
      '--step',
      'wording',
      '--go-ahead-after',
      '45'
    ]
    const { flags } = parseArgs(argv, undefined, BOT_ITEM_COMMAND_SPECS)
    const read = botItemAskFromFlags({ flags, rawArgs: argv }, BOT_ITEM_ASK_BOOLEAN_FLAGS)!
    const { ask: params } = botItemAskParams(read, 'The page needs a name.')
    expect(params).toEqual({
      context: 'The page needs a name.',
      goAheadMinutes: 45,
      questions: [
        { prompt: NAME_ASK, options: OPTIONS, recommended: 1, reversible: true, step: 'wording' }
      ]
    })
    const { store, uid, sweep, comments } = setup()
    store.set(uid, { status: 'needs_you', ask: params }, AGENT, T0)
    expect(sweep(T0 + 44 * MIN)).toEqual([])
    expect(sweep(T0 + 45 * MIN)).toHaveLength(1)
    expect(comments()[0]?.data.text).toBe('Summary')
  })

  it('refuses a time out of range and --reversible taking a value', () => {
    const read = (...rest: string[]) => {
      const argv = ['bot', 'item', 'set', '7', '--ask', NAME_ASK, '--option', 'A', ...rest]
      const { flags } = parseArgs(argv, undefined, BOT_ITEM_COMMAND_SPECS)
      return botItemAskFromFlags({ flags, rawArgs: argv }, BOT_ITEM_ASK_BOOLEAN_FLAGS)
    }
    expect(() => read('--reversible', '--step', 'wording', '--go-ahead-after', '2')).toThrow(
      /5 to 10080/
    )
    expect(() => read('--reversible=yes')).toThrow(/--reversible takes no value/)
  })
})

describe('what never goes ahead', () => {
  it('waits on a question not marked reversible', () => {
    const { store, uid, ask, sweep } = setup()
    ask([{ prompt: NAME_ASK, options: OPTIONS, recommended: 0 }])
    expect(sweep(T0 + 10_000 * MIN)).toEqual([])
    expect(store.get(uid)?.status).toBe('needs_you')
  })

  it('waits when any question of the ask is not reversible', () => {
    const { ask, reversible, sweep } = setup()
    ask([reversible(), { prompt: 'Ship it tonight?', options: OPTIONS, recommended: 0 }])
    expect(sweep(T0 + 10_000 * MIN)).toEqual([])
  })

  it('refuses --reversible with no recommended answer, and waits on one stored anyway', () => {
    const { store, uid, ask, storeAskAs, sweep } = setup()
    expect(() =>
      ask([{ prompt: NAME_ASK, options: OPTIONS, reversible: true, step: 'wording' }])
    ).toThrow(/--reversible needs the --recommended answer/)
    const askId = ask([{ prompt: NAME_ASK, options: OPTIONS }])
    storeAskAs(askId, [{ prompt: NAME_ASK, options: OPTIONS, reversible: true, step: 'wording' }])
    expect(sweep(T0 + 10_000 * MIN)).toEqual([])
    expect(store.get(uid)?.status).toBe('needs_you')
  })

  it('refuses a hard gate marked reversible, and checks the words again when it would go ahead', () => {
    const { store, uid, ask, storeAskAs, sweep } = setup()
    const gated: Question = {
      prompt: 'Delete the old staging branch?',
      options: [{ label: 'Yes' }, { label: 'No' }],
      recommended: 0,
      reversible: true,
      step: 'local-edit'
    }
    expect(() => ask([gated])).toThrow(/hard gate \(delete\)/)
    const hidden: Question = {
      prompt: 'Go on with the cleanup?',
      options: [{ label: 'Yes' }, { label: 'No' }],
      recommended: 0,
      reversible: true,
      step: 'local-edit'
    }
    expect(() =>
      ask([{ ...hidden, options: [{ label: 'Paste the API key' }, { label: 'Skip' }] }])
    ).toThrow(/hard gate \(secret\)/)
    // An asker on a build without the write check: the sweep reads the hard gate in the words itself.
    const askId = ask([{ prompt: 'Go on?', options: OPTIONS, recommended: 0 }])
    storeAskAs(askId, [gated])
    expect(sweep(T0 + 10_000 * MIN)).toEqual([])
    expect(store.get(uid)?.status).toBe('needs_you')
  })

  // BAD-1920: neutral words name no hard gate, so the step the answer starts decides.
  const NEUTRAL: [string, string][] = [
    ['push', 'Ship the release branch up?'],
    ['force-push', 'Line the shared branch up with mine?'],
    ['send', 'Share the summary with the partner group?'],
    ['delete', 'Tidy away the old staging area?'],
    ['spend', 'Move us to the bigger runner?']
  ]

  it('refuses a hard step marked reversible, however plainly the question is worded', () => {
    const { ask } = setup()
    for (const [step, prompt] of NEUTRAL) {
      const question = { prompt, options: OPTIONS, recommended: 0, reversible: true, step }
      expect(() => ask([question]), step).toThrow(
        new RegExp(`A ${step} step always waits for the owner`)
      )
    }
  })

  it('waits on a hard step stored anyway, and on a reversible question that names no step', () => {
    const { store, uid, ask, storeAskAs, sweep } = setup()
    for (const [step, prompt] of [...NEUTRAL, ['', NAME_ASK]]) {
      const askId = ask([{ prompt, options: OPTIONS, recommended: 0 }])
      const question = { prompt, options: OPTIONS, recommended: 0, reversible: true }
      storeAskAs(askId, [step ? { ...question, step } : question])
      expect(sweep(T0 + 10_000 * MIN), step || 'no step').toEqual([])
      expect(store.get(uid)?.status).toBe('needs_you')
    }
  })

  it('refuses --reversible with no --step, and a step it does not know', () => {
    const { ask } = setup()
    expect(() =>
      ask([{ prompt: NAME_ASK, options: OPTIONS, recommended: 0, reversible: true }])
    ).toThrow(/--reversible needs the --step/)
    expect(() =>
      ask([{ prompt: NAME_ASK, options: OPTIONS, recommended: 0, reversible: true, step: 'tidy' }])
    ).toThrow(/--step takes one of/)
  })

  it('waits while an owner step in the ask is still open', () => {
    const { store, uid, ask, reversible, sweep } = setup()
    store.set(uid, { steps: [{ title: 'Open the page' }] }, AGENT, T0)
    ask([reversible()])
    expect(sweep(T0 + 10_000 * MIN)).toEqual([])
    expect(store.get(uid)?.status).toBe('needs_you')
  })
})

describe('the owner answering first, and both together', () => {
  it("keeps the owner's earlier answer and takes no default", () => {
    const { store, uid, ask, reversible, sweep, comments } = setup()
    const askId = ask([reversible()])
    store.ownerComment(uid, 'Summary', OWNER, [], T0 + 29 * MIN, undefined, askId)
    expect(sweep(T0 + 30 * MIN)).toEqual([])
    expect(comments().map((event) => event.data.text)).toEqual(['Summary'])
    expect(store.forkGoAheadTaken([AGENT.botId], T0 + 31 * MIN)).toEqual([])
  })

  it('takes no default once the owner commented on the item, even without answering', () => {
    const { store, uid, ask, reversible, sweep } = setup()
    ask([reversible()])
    // A plain comment leaves the ask open (upstream), but the owner is on it.
    store.ownerComment(uid, 'Looking at this now', OWNER, [], T0 + MIN, undefined, undefined, true)
    expect(store.get(uid)?.status).toBe('needs_you')
    expect(sweep(T0 + 10_000 * MIN)).toEqual([])
    expect(store.get(uid)?.status).toBe('needs_you')
  })

  it("keeps the owner's answer that lands at the same instant, ahead of the pass", () => {
    const { store, uid, ask, reversible, sweep, comments } = setup()
    const askId = ask([reversible()])
    const due = T0 + 30 * MIN
    store.ownerComment(uid, 'Summary', OWNER, [], due, 'press-1', askId)
    expect(sweep(due)).toEqual([])
    expect(comments().map((event) => event.data.text)).toEqual(['Summary'])
  })

  it("takes the owner's answer that lands just after the pass as the answer, replacing the default", () => {
    const { store, uid, ask, reversible, sweep, comments } = setup()
    const askId = ask([reversible()])
    const due = T0 + 30 * MIN
    sweep(due)
    // Upstream would refuse a quick reply to an ask no longer waiting; this one is kept.
    const outcome = store.ownerComment(uid, 'Summary', OWNER, [], due, 'press-1', askId)
    expect(outcome.eventId).not.toBeNull()
    const [taken, owners] = comments()
    expect(owners?.data).toMatchObject({
      text: 'Summary',
      forkReplacesDefault: botItemEventId(taken!.id)
    })
    expect(store.forkGoAheadTaken([AGENT.botId], due)[0]?.replacedBy).toBe(
      botItemEventId(owners!.id)
    )
    const mail = botItemChangeMail(
      store.owedMail(0).mails.at(-1)!.changes,
      botWorkChoiceTexts(BOT_WORK_CHOICE_DEFAULTS)
    )!
    expect(mail.body).toContain('this answer replaces that one')
    // A retry of the same press makes no second comment.
    store.ownerComment(uid, 'Summary', OWNER, [], due, 'press-1', askId)
    expect(comments()).toHaveLength(2)
  })

  it('leaves a later ask to upstream: an answer to the old one is refused once the agent asks again', () => {
    const { store, uid, ask, reversible, sweep } = setup()
    const first = ask([reversible()])
    sweep(T0 + 30 * MIN)
    ask([{ prompt: 'Add a link in the footer too?', options: OPTIONS, recommended: 0 }])
    expect(() =>
      store.ownerComment(uid, 'Summary', OWNER, [], T0 + 31 * MIN, undefined, first)
    ).toThrow(/new question/)
  })
})

// BAD-1962: the answer that replaces a default passes every argument after the ones it rewrites to
// upstream's ownerComment, so upstream's Slack card answer guard (and any later parameter) still holds.
// Pinned at 12: a new parent parameter fails the typecheck here, so read it before passing it through.
const OWNER_COMMENT_PARAMETERS: Required<Parameters<BotItemsOwner['ownerComment']>>['length'] = 12

describe("the owner's answer that replaces a default keeps upstream's arguments (BAD-1962)", () => {
  it('refuses a Slack card answer the guard would refuse, rather than storing it as the replacement', () => {
    const { store, uid, ask, reversible, sweep, comments } = setup()
    const askId = ask([reversible()])
    sweep(T0 + 30 * MIN)
    expect(() =>
      store.ownerComment(
        uid,
        'Summary',
        OWNER,
        [],
        T0 + 31 * MIN,
        'slack-1',
        askId,
        false,
        [],
        [],
        {
          accountId: 'account-1',
          hostId: 'host-1',
          botId: AGENT.botId,
          rootChatId: AGENT.chatId,
          externalId: 'C0000000001',
          cycle: 1,
          askEventId: askId
        }
      )
    ).toThrow(/no longer open/)
    expect(comments()).toHaveLength(1)
  })

  it('hands upstream every argument after the question and plain flag it rewrites', () => {
    const { store, uid, ask, reversible, sweep } = setup()
    const askId = ask([reversible()])
    sweep(T0 + 30 * MIN)
    const parent = vi.spyOn(BotItemsOwner.prototype, 'ownerComment')
    const args: Parameters<BotItemsOwner['ownerComment']> = [
      uid,
      'Summary',
      OWNER,
      [],
      T0 + 31 * MIN,
      'press-9',
      askId,
      false,
      [],
      [0],
      undefined,
      true
    ]
    expect(args).toHaveLength(OWNER_COMMENT_PARAMETERS)
    try {
      store.ownerComment(...args)
      const passed = parent.mock.calls.at(-1)!
      expect(passed).toHaveLength(OWNER_COMMENT_PARAMETERS)
      expect(passed.slice(0, 6)).toEqual(args.slice(0, 6))
      expect(passed.slice(6, 8)).toEqual([undefined, false])
      expect(passed.slice(8)).toEqual(args.slice(8))
    } finally {
      parent.mockRestore()
    }
  })
})

describe('the setting', () => {
  function deps(enabled: boolean | undefined) {
    const forkGoAheadDue = vi.fn(async () => [])
    return {
      forkGoAheadDue,
      deps: {
        settings: () => (enabled === undefined ? {} : { forkItemGoAhead: enabled }),
        bots: () => [{ id: AGENT.botId, paused: false }],
        existingStore: async () => ({ forkGoAheadDue }),
        changed: vi.fn(),
        sendOwedMail: vi.fn(async () => {}),
        paused: () => null
      }
    }
  }

  it('is off until turned on', async () => {
    const off = deps(undefined)
    expect(await itemGoAheadTick(off.deps, T0)).toBe(0)
    expect(off.forkGoAheadDue).not.toHaveBeenCalled()
    const on = deps(true)
    await itemGoAheadTick(
      { ...on.deps, settings: () => ({ forkItemGoAhead: true, forkItemGoAheadMinutes: 45 }) },
      T0
    )
    expect(on.forkGoAheadDue).toHaveBeenCalledWith(T0, 45, [AGENT.botId])
  })

  it('holds while pause all is engaged', async () => {
    const on = deps(true)
    expect(await itemGoAheadTick({ ...on.deps, paused: () => 'Paused by pause-all' }, T0)).toBe(0)
    expect(on.forkGoAheadDue).not.toHaveBeenCalled()
  })

  it('needs a person to change: an agent cannot turn it on', () => {
    expect(forkSettingNeedsPerson('forkItemGoAhead')).toBe(true)
    expect(forkSettingNeedsPerson('forkItemGoAheadMinutes')).toBe(true)
  })
})
