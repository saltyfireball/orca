import { rmSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { temporaryDirectories } from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { TERMINAL_SEND_METHODS } from '../../rpc/methods/terminal/terminal-send-method'
import { terminalSendHandler } from '../../../../cli/terminals/terminal-send'
import { RuntimeClient } from '../../../../cli/runtime/client'
import { startHeldPromptPane } from './held-agent-prompt-pane.test-support'

afterEach(() => {
  vi.useRealTimers()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const RULE = '─'.repeat(80)
const claude = (text: string): string =>
  `\x1b[?2004h\x1b[2J\x1b[H● Ready.\r\n${RULE}\r\n❯ ${text}\x1b7\r\n${RULE}\r\n  ? for shortcuts\x1b8`
const opencode = (text: string): string =>
  `\x1b[?2004h\x1b[2J\x1b[H┃\r\n┃  ${text}\x1b7\r\n┃\r\n┃  Build · model\x1b8`
// pi-zentui frames Pi's editor and draws the model inside it.
const pi = (text: string): string =>
  `\x1b[?2004h\x1b[2J\x1b[H● Ready.\r\n${RULE}\r\n| ${text}\x1b7\r\n|\r\n| GPT-5.5\r\n${RULE}\r\n~/repo\x1b8`
const composers = { claude, opencode, pi }
const rightOfCursor = (text: string): string => `\x1b7${text}\x1b8`

it.each<{
  agent: keyof typeof composers
  holds: string
  idleScreen: string
  refuseComposerDraft?: boolean
  /** What Pi's extension last said of its input box. */
  reportedDraft?: boolean
  pastes: boolean
}>([
  { agent: 'claude', holds: 'typed text', idleScreen: claude('/hel'), pastes: false },
  {
    agent: 'claude',
    holds: 'a parked paste',
    idleScreen: claude('[Pasted text #1 +20 lines]'),
    pastes: false
  },
  {
    agent: 'claude',
    holds: 'only the ! of shell mode',
    idleScreen: claude('').replace('❯ ', '!\u00a0'),
    pastes: false
  },
  { agent: 'claude', holds: 'nothing', idleScreen: claude(''), pastes: true },
  {
    agent: 'claude',
    holds: 'a dim suggestion',
    idleScreen: claude(rightOfCursor('\x1b[2mTry "fix lint errors"\x1b[0m')),
    pastes: true
  },
  {
    agent: 'claude',
    holds: 'a suggestion painted without colors',
    idleScreen: claude(rightOfCursor('Try "fix lint errors"')),
    pastes: true
  },
  {
    agent: 'claude',
    holds: 'typed text, sent without the refusal',
    idleScreen: claude('/hel'),
    refuseComposerDraft: false,
    pastes: true
  },
  {
    agent: 'opencode',
    holds: 'the placeholder before 1.18.28',
    idleScreen: opencode(rightOfCursor('Ask anything... "Fix broken tests"')),
    pastes: true
  },
  {
    agent: 'opencode',
    holds: 'the placeholder since 1.18.28',
    idleScreen: opencode(rightOfCursor('Ask anything… "Fix broken tests"')),
    pastes: true
  },
  {
    agent: 'opencode',
    holds: 'typed text that reads like the placeholder',
    idleScreen: opencode('Ask anything... "Fix broken tests"'),
    pastes: false
  },
  {
    agent: 'pi',
    holds: "only an extension's own rows, which Pi reports empty",
    idleScreen: pi(''),
    reportedDraft: false,
    pastes: true
  },
  {
    agent: 'pi',
    holds: 'text pasted after Pi reported it empty',
    idleScreen: pi('half typed'),
    reportedDraft: false,
    pastes: false
  }
])(
  'a dispatch into a $agent composer holding $holds pastes=$pastes',
  async ({ agent, idleScreen, refuseComposerDraft = true, reportedDraft, pastes }) => {
    const composer = composers[agent]
    const pane = await startHeldPromptPane({
      agent,
      idleScreen,
      afterPaste: `${composer('Carry out the task.')}\x1b[?25h`,
      onEnter: () => composer('')
    })
    vi.spyOn(pane.runtime.parts.input.terminalInputHolds, 'readReportedDraft').mockReturnValue(
      reportedDraft
    )
    try {
      const sent = pane.send('Carry out the task.', {
        inputKind: 'orchestration',
        refuseComposerDraft
      })
      if (pastes) {
        await sent
        expect(pane.writes[0]).toContain('Carry out the task.')
      } else {
        await expect(sent).rejects.toMatchObject({ code: 'agent_prompt_composer_not_empty' })
        expect(pane.writes).toEqual([])
      }
    } finally {
      await pane.exit()
    }
  }
)

it('refuses a CLI prompt over a draft a person typed, not over one the CLI typed', async () => {
  const pane = await startHeldPromptPane({
    agent: 'claude',
    idleScreen: claude('/hel'),
    afterPaste: `${claude('/helpBuild is green.')}\x1b[?25h`,
    onEnter: () => claude('')
  })
  const { runtime, handle, writes } = pane
  const rpc = new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS })
  const cliSend = (params: { text: string; enter?: true; agentPrompt?: true }) =>
    rpc.dispatch({
      id: 'send',
      authToken: 'token',
      method: 'terminal.send',
      params: { terminal: handle, client: { id: 'orca-cli', type: 'desktop' }, ...params }
    })
  try {
    runtime.parts.records.terminalRunFacts.recordInput('pty-claude', 'driving', '/hel')
    await expect(
      cliSend({ text: 'Build is green.', enter: true, agentPrompt: true })
    ).resolves.toMatchObject({
      ok: true,
      result: { send: { handle, accepted: false, bytesWritten: 0 } }
    })
    expect(writes).toEqual([])

    await cliSend({ text: 'p' })
    await pane.paint(claude('/help'))
    await pane.send('Build is green.', {
      inputKind: 'driving',
      refuseComposerDraft: 'person-typed'
    })
    expect(writes[1]).toContain('Build is green.')
  } finally {
    await pane.exit()
  }
})

// Fork (BAD-2256): after a restart Orca no longer knows a person typed the `!`.
it('refuses a CLI prompt in shell mode whoever left it there, and sends it once shell mode is left', async () => {
  const pane = await startHeldPromptPane({
    agent: 'claude',
    idleScreen: claude('').replace('❯ ', '!\u00a0'),
    afterPaste: `${claude('Build is green.')}\x1b[?25h`,
    onEnter: () => claude('')
  })
  const send = () =>
    pane.send('Build is green.', { inputKind: 'driving', refuseComposerDraft: 'person-typed' })
  try {
    await expect(send()).rejects.toMatchObject({
      code: 'agent_prompt_composer_not_empty',
      message: expect.stringContaining('shell mode')
    })
    expect(pane.writes).toEqual([])
    await pane.paint(claude(''))
    await send()
    expect(pane.writes[0]).toContain('Build is green.')
  } finally {
    await pane.exit()
  }
})

it.each([
  {
    holds: 'shell mode',
    idleScreen: claude('').replace('❯ ', '!\u00a0'),
    personTyped: '',
    reason: 'shell-mode',
    why: "The agent's input box is in shell mode (it starts with !), where the text would run as a command, so nothing was typed. Press Backspace in that terminal until the ! is gone, then send again."
  },
  // Fork (BAD-2283)
  {
    holds: 'text a person typed',
    idleScreen: claude('my draft'),
    personTyped: 'my draft',
    reason: 'unsent-text',
    why: "The agent's input box holds text that a person typed and has not sent, so nothing was typed. Send again once they have sent or cleared it, or use another terminal."
  }
])('prints why a prompt over $holds was refused, in text and in --json', async (held) => {
  const { reason, why } = held
  const pane = await startHeldPromptPane({
    agent: 'claude',
    idleScreen: held.idleScreen,
    afterPaste: `${claude('Build is green.')}\x1b[?25h`,
    onEnter: () => claude('')
  })
  const { runtime, handle, writes } = pane
  const rpc = new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS })
  const client = Object.assign(new RuntimeClient('/nonexistent'), {
    getCliStatus: async () => ({
      id: 'status',
      ok: true,
      result: {
        app: { running: true, pid: 1 },
        runtime: { state: 'ready', reachable: true, runtimeId: 'r' },
        graph: { state: 'ready' }
      },
      _meta: { runtimeId: 'r' }
    }),
    call: async (method: string, params: unknown) => {
      const response = await rpc.dispatch({ id: 'send', authToken: 'token', method, params })
      if (!response.ok) {
        throw new Error(response.error.message)
      }
      return response
    }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const exitCode = process.exitCode
  const printed = async (json: boolean): Promise<string> => {
    log.mockClear()
    const flags = new Map<string, string | boolean>([
      ['terminal', handle],
      ['text', 'Build is green.'],
      ['enter', true]
    ])
    await terminalSendHandler({ flags, client, cwd: '/', json })
    return log.mock.calls.flat().join('\n')
  }
  try {
    if (held.personTyped) {
      runtime.parts.records.terminalRunFacts.recordInput('pty-claude', 'driving', held.personTyped)
    }
    expect(await printed(false)).toBe(`Input refused by ${handle}: ${reason}.\n${why}`)
    const json = await printed(true)
    expect(json).not.toContain('my draft')
    expect(JSON.parse(json)).toMatchObject({
      result: {
        send: {
          handle,
          accepted: false,
          bytesWritten: 0,
          refusedReason: reason,
          refusedMessage: why
        }
      }
    })
    expect(writes).toEqual([])
    await pane.paint(claude(''))
    await pane.send('Build is green.', {
      inputKind: 'driving',
      refuseComposerDraft: 'person-typed'
    })
    expect(writes[0]).toContain('Build is green.')
  } finally {
    process.exitCode = exitCode
    log.mockRestore()
    await pane.exit()
  }
})
