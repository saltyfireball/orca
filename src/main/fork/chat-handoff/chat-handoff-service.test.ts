import { describe, expect, it, vi } from 'vitest'
import { readChatHandoffSettings } from '#shared/fork/chat-handoff'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { readChatHandoffRows } from './chat-handoff-entries'
import { ChatHandoffLinks } from './chat-handoff-links'
import {
  ChatHandoffService,
  type ChatHandoffChat,
  type ChatHandoffContext,
  type ChatHandoffPorts
} from './chat-handoff-service'
import { fakeHistoryHost, row, said } from './chat-handoff-test-fixtures'
import { limitHandoffsDue } from './chat-handoff-on-limit'
import type { LimitResumeEntry } from '#shared/fork/limit-resume'

const CLAUDE = 'chat-claude-0001'
const CODEX = 'chat-codex-00001'
const OWNER = 'owner' as const

function chat(overrides: Partial<ChatHandoffChat> = {}): ChatHandoffChat {
  return {
    sessionId: CLAUDE,
    agent: 'claude',
    workspaceId: 'wt-1',
    name: 'Fix the login',
    inTurn: false,
    limitResumeScheduled: false,
    permissionMode: 'full-access',
    ...overrides
  }
}

function talk(from: number, count: number): AgentJournalRenderItem[] {
  return Array.from({ length: count }, (_, index) =>
    said(from + index, index % 2 === 0 ? 'user' : 'assistant', `line ${from + index}`)
  )
}

function rig(
  options: {
    chats?: ChatHandoffChat[]
    journals?: Record<string, AgentJournalRenderItem[]>
    context?: ChatHandoffContext
    settings?: Record<string, unknown>
    stopTurn?: boolean
  } = {}
) {
  const chats = new Map((options.chats ?? [chat()]).map((entry) => [entry.sessionId, entry]))
  const journals = options.journals ?? { [CLAUDE]: talk(1, 6) }
  const links = new ChatHandoffLinks(null)
  const ports: ChatHandoffPorts = {
    settings: () => readChatHandoffSettings(options.settings ?? null),
    chat: (id) => chats.get(id) ?? null,
    rows: (id, after) => readChatHandoffRows(fakeHistoryHost(journals[id] ?? []), id, { after }),
    context: async () =>
      options.context ?? { windowTokens: 200_000, usedTokens: 20_000, estimatedTokens: 0 },
    newChatMode: () => 'ask',
    stopTurn: vi.fn(async () => options.stopTurn ?? true),
    create: vi.fn(async () => ({ ok: true as const, sessionId: CODEX })),
    send: vi.fn(async () => 'sent' as const),
    cancelLimitResume: vi.fn(async () => true),
    links,
    now: () => 1000
  }
  return { service: new ChatHandoffService(ports), ports, links }
}

describe('ChatHandoffService', () => {
  it('starts a new chat of the other agent in the same workspace with the history', async () => {
    const { service, ports, links } = rig()
    const result = await service.start({
      person: 'teammate:bot-1:usr_mate',
      sessionId: CLAUDE,
      to: 'codex',
      focus: true
    })
    expect(result).toMatchObject({
      status: 'started',
      mode: 'new',
      sessionId: CODEX,
      agent: 'codex',
      name: 'Fix the login (Codex)',
      entries: 6,
      omittedOlder: false
    })
    const created = vi.mocked(ports.create).mock.calls[0][0]
    // The new chat lands in the tab list of the person the start named (BAD-1657).
    expect(created).toMatchObject({
      workspaceId: 'wt-1',
      agent: 'codex',
      focus: true,
      person: 'teammate:bot-1:usr_mate'
    })
    expect(created.text).toContain('[#1 user, writer unknown]\n> line 1')
    expect(created.text).toContain(`Orca chat ${CLAUDE}`)
    expect(links.all()).toEqual([
      { from: CLAUDE, fromAgent: 'claude', to: CODEX, toAgent: 'codex', throughSeq: 6, at: 1000 }
    ])
  })

  it('refuses when off, unknown, the same agent, or another agent', async () => {
    expect(
      await rig({ settings: { forkChatHandoff: false } }).service.start({
        person: OWNER,
        sessionId: CLAUDE,
        to: 'codex'
      })
    ).toMatchObject({ status: 'refused', reason: 'disabled' })
    const { service } = rig({ chats: [chat(), chat({ sessionId: 'chat-gemini-01', agent: 'x' })] })
    expect(
      await service.start({ person: OWNER, sessionId: 'chat-nobody-001', to: 'codex' })
    ).toMatchObject({
      reason: 'not-found'
    })
    expect(await service.start({ person: OWNER, sessionId: CLAUDE, to: 'claude' })).toMatchObject({
      reason: 'same-agent'
    })
    expect(
      await service.start({ person: OWNER, sessionId: 'chat-gemini-01', to: 'codex' })
    ).toMatchObject({
      reason: 'unsupported-agent'
    })
  })

  it('refuses a busy chat unless asked to stop it, then stops it first', async () => {
    const busy = rig({ chats: [chat({ inTurn: true })] })
    expect(
      await busy.service.start({ person: OWNER, sessionId: CLAUDE, to: 'codex' })
    ).toMatchObject({
      reason: 'source-busy'
    })
    expect(busy.ports.create).not.toHaveBeenCalled()
    const stopped = await busy.service.start({
      person: OWNER,
      sessionId: CLAUDE,
      to: 'codex',
      stop: true
    })
    expect(stopped).toMatchObject({ status: 'started', stoppedSource: true })
    const stuck = rig({ chats: [chat({ inTurn: true })], stopTurn: false })
    expect(
      await stuck.service.start({ person: OWNER, sessionId: CLAUDE, to: 'codex', stop: true })
    ).toMatchObject({ reason: 'source-busy' })
  })

  it('plans without starting anything on a dry run', async () => {
    const { service, ports, links } = rig()
    const result = await service.start({
      person: OWNER,
      sessionId: CLAUDE,
      to: 'codex',
      dryRun: true
    })
    expect(result).toMatchObject({ status: 'planned', mode: 'new', sessionId: null })
    expect(result.status === 'planned' && result.message).toContain('[#6 assistant]\n> line 6')
    expect(ports.create).not.toHaveBeenCalled()
    expect(links.all()).toHaveLength(0)
  })

  // BAD-2156: the stamps the host wrote on the source's rows reach the message.
  it('names who wrote each message of the source', async () => {
    const wrote = (seq: number, stamp: Record<string, unknown>) =>
      row(seq, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: `note ${seq}` }],
        ...stamp
      })
    const { service } = rig({
      journals: {
        [CLAUDE]: [
          wrote(1, { typedBy: { by: 'host' } }),
          wrote(2, { typedBy: { by: 'device', deviceId: 'dev-2', account: 'Mate' } }),
          wrote(3, { typedBy: { by: 'agent' } }),
          wrote(4, { typedBy: { by: 'host' }, from: { kind: 'agent', name: 'Helper' } }),
          wrote(5, {})
        ]
      }
    })
    const plan = await service.start({
      person: OWNER,
      sessionId: CLAUDE,
      to: 'codex',
      dryRun: true
    })
    expect(plan.status === 'planned' && plan.message).toContain(
      [
        '[#1 user] note 1',
        "[#2 user, not the owner: a device not marked as the owner's]\n> note 2",
        '[#3 user, not the owner: an agent]\n> note 3',
        '[#4 user, not the owner: relayed from another agent]\n> note 4',
        '[#5 user, writer unknown]\n> note 5'
      ].join('\n')
    )
  })

  // BAD-2276: Codex loads the skill any `$name` in a turn names, a quoted one too.
  it('names no skill to Codex in the history, only in the request typed for it', async () => {
    const words = 'run $greet in $HOME, ${PATH} costs 5$'
    const mine = row(1, {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: words }],
      typedBy: { by: 'host' }
    })
    const codexChat = chat({ sessionId: CODEX, agent: 'codex', name: 'Use $greet' })
    const planned = async (from: string, to: 'codex' | 'claude') => {
      const { service } = rig({
        chats: [chat({ name: 'Use $greet' }), codexChat],
        journals: { [from]: [mine, said(2, 'assistant', words)] }
      })
      const ask = { person: OWNER, sessionId: from, to, dryRun: true, request: 'Now use $greet' }
      const plan = await service.start(ask)
      return plan.status === 'planned' ? (plan.message ?? '') : ''
    }
    const toCodex = await planned(CLAUDE, 'codex')
    expect(toCodex).toContain('[#1 user] run \\u0024greet in \\u0024HOME, ${PATH} costs 5$')
    expect(toCodex.match(/\$[\w:-]+/g)).toEqual(['$greet'])
    expect(toCodex.endsWith('Now use $greet')).toBe(true)
    expect(await planned(CODEX, 'claude')).toContain(`> ${words}`)
  })

  it('refuses an empty chat with no request', async () => {
    const { service } = rig({ journals: { [CLAUDE]: [] } })
    expect(await service.start({ person: OWNER, sessionId: CLAUDE, to: 'codex' })).toMatchObject({
      reason: 'empty'
    })
  })

  it('cancels the source resume at a usage limit reset', async () => {
    const { service, ports } = rig({ chats: [chat({ limitResumeScheduled: true })] })
    const result = await service.start({ person: OWNER, sessionId: CLAUDE, to: 'codex' })
    expect(result).toMatchObject({ status: 'started', cancelledLimitResume: true })
    expect(ports.cancelLimitResume).toHaveBeenCalledWith(CLAUDE)
  })

  it('hands back into the earlier chat with only what is new while it has room', async () => {
    const codexChat = chat({ sessionId: CODEX, agent: 'codex', name: 'Fix the login (Codex)' })
    const journals = { [CLAUDE]: talk(1, 6), [CODEX]: talk(1, 10) }
    const { service, ports } = rig({ chats: [chat(), codexChat], journals })
    await service.start({ person: OWNER, sessionId: CLAUDE, to: 'codex' })
    const back = await service.start({ person: OWNER, sessionId: CODEX, to: 'claude' })
    expect(back).toMatchObject({ status: 'started', mode: 'continue', sessionId: CLAUDE })
    const [target, text] = vi.mocked(ports.send).mock.calls[0]
    expect(target).toBe(CLAUDE)
    expect(text).toContain('[#10 assistant]\n> line 10')
    // Codex then works on; the next handoff to Claude carries only rows after the last one.
    journals[CODEX] = talk(1, 14)
    await service.start({ person: OWNER, sessionId: CODEX, to: 'claude' })
    const second = vi.mocked(ports.send).mock.calls[1][1]
    expect(second).toContain('[#11 user, writer unknown]\n> line 11')
    expect(second).not.toContain('[#10 assistant]')
  })

  it('starts fresh when the earlier chat has no room, or when asked', async () => {
    const codexChat = chat({ sessionId: CODEX, agent: 'codex' })
    const journals = { [CLAUDE]: talk(1, 6), [CODEX]: talk(1, 10) }
    const full = rig({
      chats: [chat(), codexChat],
      journals,
      context: { windowTokens: 200_000, usedTokens: 199_000, estimatedTokens: 0 }
    })
    await full.service.start({ person: OWNER, sessionId: CLAUDE, to: 'codex' })
    vi.mocked(full.ports.create).mockResolvedValueOnce({ ok: true, sessionId: 'chat-claude-0002' })
    expect(
      await full.service.start({ person: OWNER, sessionId: CODEX, to: 'claude' })
    ).toMatchObject({
      mode: 'new',
      freshReason: 'context-full',
      sessionId: 'chat-claude-0002'
    })
    const asked = rig({ chats: [chat(), codexChat], journals })
    await asked.service.start({ person: OWNER, sessionId: CLAUDE, to: 'codex' })
    expect(
      await asked.service.start({ person: OWNER, sessionId: CODEX, to: 'claude', fresh: true })
    ).toMatchObject({ mode: 'new', freshReason: 'asked' })
    const off = rig({
      chats: [chat(), codexChat],
      journals,
      settings: { forkChatHandoffReuse: false }
    })
    await off.service.start({ person: OWNER, sessionId: CLAUDE, to: 'codex' })
    expect(
      await off.service.start({ person: OWNER, sessionId: CODEX, to: 'claude' })
    ).toMatchObject({
      mode: 'new'
    })
  })

  it('reports a create the host refused', async () => {
    const { service, ports, links } = rig()
    vi.mocked(ports.create).mockResolvedValueOnce({ ok: false, message: 'memory is full' })
    expect(await service.start({ person: OWNER, sessionId: CLAUDE, to: 'codex' })).toMatchObject({
      status: 'refused',
      reason: 'create-failed',
      message: 'memory is full'
    })
    expect(links.all()).toHaveLength(0)
  })
})

describe('limitHandoffsDue', () => {
  const entry: LimitResumeEntry = {
    id: `chat:${CLAUDE}`,
    kind: 'chat',
    paneKey: `chat:${CLAUDE}`,
    sessionId: CLAUDE,
    worktreeId: 'wt-1',
    agent: 'claude',
    title: 'Fix the login',
    resetsAt: 500,
    resumeAt: 560,
    tries: 0,
    maxTries: 5,
    state: 'parked',
    line: ''
  }

  it('hands off parked chats once, only when set to auto', () => {
    const auto = { enabled: true, onLimit: 'auto' as const }
    expect(limitHandoffsDue([entry], new Set(), auto)).toEqual([
      { sessionId: CLAUDE, to: 'codex', key: `${CLAUDE}:500` }
    ])
    expect(limitHandoffsDue([entry], new Set([`${CLAUDE}:500`]), auto)).toEqual([])
    expect(limitHandoffsDue([entry], new Set(), { enabled: true, onLimit: 'offer' })).toEqual([])
    expect(limitHandoffsDue([entry], new Set(), { enabled: false, onLimit: 'auto' })).toEqual([])
  })
})
