// BAD-2197: `orca bot set` takes every flag upstream's own command takes, through the real CLI.
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getRuntimeMetadataPath } from '#shared/remote-runtime/bootstrap/runtime-bootstrap'
import { runCliMain } from '../cli-main'
import { BOT_COMMAND_SPECS } from '../specs/bot'
import { FORK_BOT_SET_COMMAND_SPECS } from './bot-set-specs'
import { UPSTREAM_BOT_SET_FLAGS } from './bot-set-upstream'

type Call = { method: string; params: Record<string, unknown> }

const bots = [{ id: 'bot:lantern', name: 'Lantern', agent: 'claude' }]
let profile = ''
let server: Server
let sent: Call[] = []
const output = vi.spyOn(console, 'log').mockImplementation(() => {})

beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'orca-bot-choices-'))
  sent = []
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-bot-choices-${randomUUID()}`
    : join(profile, 'runtime.sock')
  server = createServer((socket) => {
    let input = ''
    socket.setEncoding('utf8').on('data', (chunk: string) => {
      input += chunk
      if (!input.endsWith('\n')) {
        return
      }
      const request: Call & { id: string } = JSON.parse(input)
      if (request.method !== 'bots.list') {
        sent.push({ method: request.method, params: request.params })
      }
      const result = request.method === 'bots.list' ? { bots } : { bot: bots[0], rejected: [] }
      socket.end(
        `${JSON.stringify({ id: request.id, _meta: { runtimeId: 'test' }, ok: true, result })}\n`
      )
    })
  })
  server.listen(endpoint)
  await once(server, 'listening')
  await writeFile(
    getRuntimeMetadataPath(profile),
    JSON.stringify({
      runtimeId: 'test',
      pid: process.pid,
      authToken: 'fixture',
      startedAt: 1,
      transports: [{ kind: windows ? 'named-pipe' : 'unix', endpoint }]
    }),
    { mode: 0o600 }
  )
  vi.stubEnv('ORCA_USER_DATA_PATH', profile)
  for (const name of ['ORCA_SESSION_TOOL_TOKEN', 'ORCA_TERMINAL_HANDLE', 'ORCA_AGENT_SESSION_ID']) {
    vi.stubEnv(name, undefined)
  }
})

afterEach(async () => {
  process.exitCode = undefined
  vi.unstubAllEnvs()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await rm(profile, { recursive: true })
})

async function set(...args: string[]) {
  await runCliMain(['bot', 'set', '--environment', 'local', '--json', ...args], profile)
  return JSON.parse(output.mock.lastCall![0])
}

const saved = (updates: Record<string, unknown>) => ({
  method: 'bots.update',
  params: { botId: 'bot:lantern', updates }
})

describe('how a bot works, from orca bot set', () => {
  it('saves and clears --code-work and --questions on one bot', async () => {
    expect(await set('--bot', 'Lantern', '--code-work', 'workers')).toMatchObject({ ok: true })
    await set('--bot', 'Lantern', '--code-work', 'default')
    await set('--bot', 'Lantern', '--questions', 'needs-you')
    await set('--bot', 'Lantern', '--questions', 'default')
    expect(sent).toMatchObject([
      saved({ codeWork: 'workers' }),
      saved({ codeWork: null }),
      saved({ questions: 'needs-you' }),
      saved({ questions: null })
    ])
  })

  it('--all-bots saves the answer of every bot without its own', async () => {
    expect(await set('--all-bots', '--code-work', 'self', '--questions', 'chat')).toMatchObject({
      ok: true
    })
    expect(sent).toMatchObject([
      {
        method: 'fork.settings.update',
        params: { set: { botCodeWork: 'self', botQuestions: 'chat' } }
      }
    ])
  })

  it("refuses a mix, upstream's in its words, and saves nothing", async () => {
    const refused = (text: string) => ({
      ok: false,
      error: { code: 'invalid_argument', message: expect.stringContaining(text) }
    })
    expect(await set('--bot', 'Lantern', '--code-work', 'self', '--model', 'opus')).toMatchObject(
      refused('apart from --agent, --model and --effort')
    )
    expect(await set('--all-bots', '--bot', 'Lantern', '--questions', 'chat')).toMatchObject(
      refused('--all-bots takes no --bot')
    )
    expect(await set('--bot', 'Lantern', '--code-work', 'self', '--color', 'teal')).toMatchObject(
      refused('apart from --color')
    )
    expect(sent).toEqual([])
  })

  it("keeps the fork's own flags", async () => {
    expect(await set('--bot', 'Lantern', '--color', 'none')).toMatchObject({ ok: true })
    expect(sent).toMatchObject([saved({ forkRowColor: null })])
  })
})

it("the fork's flag list has every flag of upstream's orca bot set", () => {
  const setSpec = (specs: typeof BOT_COMMAND_SPECS) =>
    specs.find((spec) => spec.path.join(' ') === 'bot set')!
  const upstream = setSpec(BOT_COMMAND_SPECS)
  const fork = setSpec(FORK_BOT_SET_COMMAND_SPECS)
  const lacks = (flags: readonly string[] | undefined, has: Iterable<string>) => {
    const known = new Set(has)
    return (flags ?? []).filter((flag) => !known.has(flag))
  }
  expect(lacks(upstream.allowedFlags, fork.allowedFlags)).toEqual([])
  expect(lacks(upstream.booleanFlags, fork.booleanFlags ?? [])).toEqual([])
  // Accepted is not enough: isUpstreamBotSet must hand each of them to upstream's handler.
  expect(lacks(upstream.allowedFlags, UPSTREAM_BOT_SET_FLAGS)).toEqual([])
})
