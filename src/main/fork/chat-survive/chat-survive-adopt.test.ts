import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpawnOptions as SdkSpawnOptions } from '@anthropic-ai/claude-agent-sdk'
import { spawnProcess } from '@orca/process-host'
import type { ProviderChild } from '../../provider-process/provider-child'
import { createClaudeCodeProcessSpawn } from '../../claude/child-process/claude-agent-sdk-process-spawn'
import { chatSurviveRedeliveryFilter, chatSurviveReplayFilter } from './chat-survive-adopted-child'
import {
  ClaudeSessionAccountPins,
  setClaudeSessionAccountPinsForTests
} from '../claude-account-move/claude-session-account-pins'
import { forkChatSurviveAdopt } from './chat-survive-adopt'
import { hasChatSurviveClaim } from './chat-survive-claims'
import { forkChatSurviveQuit } from './chat-survive-detach'
import {
  chatSurviveKeptWriter,
  resetChatSurviveKeptWriterForTests
} from './chat-survive-kept-writer'
import { forkChatSurviveConsumed } from './chat-survive-registry'
import {
  refreshChatSurviveLaunchReady,
  resetChatSurviveLaunchReadyForTests
} from './chat-survive-launch-ready'
import { setChatSurviveLaunchFileReadForTests } from './chat-survive-launch-hash'
import {
  setChatSurviveAdoptionCheckMsForTests,
  setChatSurviveConfigReader
} from './chat-survive-spawn'
import { FORK_MCP_BOT_FILE_PREFIX, writeLaunchMcpConfig } from '../mcp-profiles/mcp-launch-files'
import { createChatSurviveStreamTracker } from './chat-survive-stream-mark'
import {
  noteChatSurviveRecoveryDone,
  resetChatSurviveOpenWaitForTests,
  waitForChatSurviveRecoveryAtOpen
} from './chat-survive-open-wait'

const ENTRY = join(import.meta.dirname, 'chat-survive-broker-entry.ts')
const tsxLoader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href

// Asks for two permissions, then echoes each input line it gets as {"echo": ...}. Messages carry
// a uuid, as Claude Code's do, so a test can mark them consumed.
const FAKE_CLAUDE = `
const { randomUUID } = require('node:crypto')
const say = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n')
say({ type: 'system', claude: process.pid, uuid: randomUUID() })
say({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool' } })
say({ type: 'control_request', request_id: 'r2', request: { subtype: 'can_use_tool' } })
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => say({ echo: line, uuid: randomUUID() }))
`

// A provider whose turn runs a long command: on a line it starts a tool process (a stand-in for a
// Bash tool or a build) that writes MARKER_FILE after a delay, and says so.
const FAKE_CLAUDE_LONG_COMMAND = `
const { randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const say = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n')
say({ type: 'system', claude: process.pid, uuid: randomUUID() })
require('node:readline').createInterface({ input: process.stdin }).on('line', () => {
  const tool = spawn(process.execPath, ['-e', 'setTimeout(() => require("node:fs").writeFileSync(process.env.MARKER_FILE, "done"), 3000)'], { stdio: 'ignore' })
  say({ tool: tool.pid, uuid: randomUUID() })
})
`

// BAD-1652: echoes each input line and writes it to MARKER_FILE, so a test sees what reached it.
const FAKE_CLAUDE_MARKS_INPUT = `
const { randomUUID } = require('node:crypto')
const say = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n')
say({ type: 'system', claude: process.pid, uuid: randomUUID() })
say({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool' } })
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  require('node:fs').appendFileSync(process.env.MARKER_FILE, line + '\\n')
  say({ echo: line, uuid: randomUUID() })
})
`

const dirs: string[] = []
const pids = new Set<number>()

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

beforeEach(() => refreshChatSurviveLaunchReady(ENTRY))

afterEach(() => {
  resetChatSurviveLaunchReadyForTests()
  setChatSurviveConfigReader(null)
  setClaudeSessionAccountPinsForTests(null)
  setChatSurviveLaunchFileReadForTests(null)
  setChatSurviveAdoptionCheckMsForTests(null)
  resetChatSurviveKeptWriterForTests()
  resetChatSurviveOpenWaitForTests()
  // Only processes these tests started, by their own pids.
  for (const pid of pids) {
    if (alive(pid)) {
      process.kill(pid, 'SIGKILL')
    }
  }
  pids.clear()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'csa-'))
  dirs.push(dir)
  return dir
}

/** What the app's reader does with each message: hands it on, which moves the replay mark. */
function consume(child: ProviderChild, out: string): void {
  const lines = out.split('\n')
  for (const line of lines) {
    const uuid = /"uuid":"([^"]+)"/.exec(line)?.[1]
    if (uuid) {
      forkChatSurviveConsumed(child, { uuid })
    }
  }
}

/** The first thing the child says on stderr: an adoption refusal says why there. */
function saidOnStderr(child: ProviderChild): Promise<string> {
  return new Promise((resolve) =>
    child.stderr.once('data', (chunk: Buffer) => resolve(chunk.toString('utf8')))
  )
}

function waitFor(check: () => boolean, timeout = 8000): Promise<void> {
  return vi.waitFor(() => expect(check()).toBe(true), { timeout, interval: 20 })
}

describe('chat-survive replay', () => {
  it('replays pending requests, then unconsumed messages, then everything', () => {
    const lines = [
      '{"type":"control_request","request_id":"a"}\n',
      '{"type":"assistant"}\n',
      '{"type":"control_request","request_id":"b"}\n',
      '{"type":"result"}\n',
      '{"type":"control_response","response":{"request_id":"c"}}\n',
      '{"type":"control_response","response":{"request_id":"d"}}\n'
    ]
    const seen = Buffer.byteLength(lines.slice(0, 2).join(''))
    const delivered = Buffer.byteLength(lines.slice(0, 5).join(''))
    const filter = chatSurviveReplayFilter({ out: 0, err: 0, seen, delivered, pending: ['a'] })
    let out = ''
    filter.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8')
    })
    const all = lines.join('')
    // Split mid-line, so a line below the mark spans chunks.
    filter.write(Buffer.from(all.slice(0, 30)))
    filter.write(Buffer.from(all.slice(30)))
    expect(out).toBe(`${lines[0]}${lines[3]}${lines[5]}`)
  })

  it('drops replayed prompts from the CLI redelivery, so each is asked once', () => {
    const filter = chatSurviveRedeliveryFilter(['a'])
    const chunks: Buffer[] = []
    filter.on('data', (chunk: Buffer) => chunks.push(chunk))
    const reply = {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'init',
        pending_permission_requests: [{ request_id: 'a' }, { request_id: 'b' }],
        pending_user_dialog_requests: [{ request_id: 'a' }]
      }
    }
    const later = `${JSON.stringify(reply)}\n`
    const text = `{"type":"control_request","request_id":"a"}\n${later}${later}`
    // Split inside the reply, and inside a multibyte character after it.
    const all = Buffer.from(`${text}{"x":"\u00e9"}\n`)
    filter.write(all.subarray(0, 70))
    filter.write(all.subarray(70, -4))
    filter.write(all.subarray(-4))
    const lines = Buffer.concat(chunks).toString('utf8').split('\n')
    expect(lines[0]).toBe('{"type":"control_request","request_id":"a"}')
    expect(JSON.parse(lines[1] ?? '').response).toMatchObject({
      pending_permission_requests: [{ request_id: 'b' }],
      pending_user_dialog_requests: []
    })
    // Only the first reply, to the new initialize, is rewritten.
    expect(lines[2]).toBe(JSON.stringify(reply))
    expect(lines[3]).toBe('{"x":"\u00e9"}')
  })

  it('continues a saved mark in the broker offsets', () => {
    const saved = { out: 100, err: 7, seen: 200, delivered: 300, pending: ['a'] }
    const tracker = createChatSurviveStreamTracker(saved)
    // Nothing replayed yet: the next mark is still the saved one.
    expect(tracker.mark()).toEqual(saved)
    tracker.stdout(`${'{"type":"control_request","request_id":"x"}'.padEnd(49, ' ')}\n`)
    tracker.stdout(`${'{"type":"control_request","request_id":"a"}'.padEnd(149, ' ')}\n`)
    const message = '{"type":"assistant","uuid":"22222222-0001"}\n'
    tracker.stdout(message)
    // An answered request below the mark does not come back; the pending one keeps its place.
    const end = 300 + Buffer.byteLength(message)
    expect(tracker.mark()).toMatchObject({ out: 150, seen: 200, delivered: end, pending: ['a'] })
    tracker.consumed('22222222-0001')
    expect(tracker.mark()).toMatchObject({ out: 150, seen: end })
  })
})

describe.runIf(process.platform === 'darwin')('chat-survive adoption', () => {
  // `extraArgs` stand in for launch flags; Node would take a real `--flag` as its own.
  function spawnClaude(
    cwd: string,
    extraArgs: string[] = [],
    env: Record<string, string> = {},
    script = FAKE_CLAUDE
  ) {
    // The test runs the broker entry from source, so Node needs the tsx loader in front of it.
    const spawner = createClaudeCodeProcessSpawn((spec) =>
      spawnProcess(
        spec.args?.[0] === ENTRY ? { ...spec, args: ['--import', tsxLoader, ...spec.args] } : spec
      )
    )
    const options: SdkSpawnOptions = {
      command: process.execPath,
      args: ['-e', script, ...extraArgs],
      cwd,
      env: { ...process.env, ORCA_AGENT_SESSION_ID: 'sess', ...env },
      signal: new AbortController().signal
    }
    const child = spawner.spawn(options)
    if (child.pid === undefined) {
      throw new Error('no child')
    }
    pids.add(child.pid)
    let out = ''
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8')
    })
    return { child, out: () => out }
  }

  function setup(enabled: () => boolean = () => true): string {
    const recordDir = join(tempDir(), 'chat-survive')
    setChatSurviveConfigReader(() => ({ enabled: enabled(), recordDir, entryPath: ENTRY }))
    return recordDir
  }

  // Real processes: tsx compiles the broker on first start, which can take seconds.
  it('reattaches a handed-off chat at the next start, twice, and ends it as a pipe would', async () => {
    const recordDir = setup()
    const cwd = tempDir()
    const first = spawnClaude(cwd)
    await waitFor(() => first.out().includes('"r2"'), 15_000)
    pids.add(Number(/"claude":(\d+)/.exec(first.out())?.[1]))
    first.child.stdin.write('{"type":"control_response","response":{"request_id":"r2"}}\n')
    await waitFor(() => first.out().includes('"echo"'))
    consume(first.child, first.out())
    await expect(forkChatSurviveQuit('sess', { phase: 'ready', fence: 3 })).resolves.toBe(true)
    const brokerPid = first.child.pid ?? -1

    // The next instance: recovery claims the broker and the chat's start takes it.
    const adopt = { sessionId: 'sess', ownerPid: brokerPid, platform: 'darwin' as const }
    await expect(forkChatSurviveAdopt(adopt)).resolves.toBe(true)
    expect(hasChatSurviveClaim('sess')).toBe(true)
    const second = spawnClaude(cwd)
    expect(hasChatSurviveClaim('sess')).toBe(false)
    expect(second.child.pid).toBe(brokerPid)
    second.child.stdin.write('hello\nworld\n')
    await waitFor(() => second.out().includes('"echo":"world"'))
    // The app consumed hello but quit before it consumed world.
    consume(
      second.child,
      second
        .out()
        .split('\n')
        .find((line) => line.includes('hello')) ?? ''
    )
    // The still-unanswered r1 comes again; nothing the first instance handled does.
    expect(second.out().startsWith('{"type":"control_request","request_id":"r1"')).toBe(true)
    expect(second.out()).not.toContain('"r2"')
    expect(second.out()).not.toContain('control_response')

    // A second restart works the same way, from the adopted child's own mark.
    await expect(forkChatSurviveQuit('sess', { phase: 'ready', fence: 1 })).resolves.toBe(true)
    await expect(forkChatSurviveAdopt(adopt)).resolves.toBe(true)
    const third = spawnClaude(cwd)
    expect(third.child.pid).toBe(brokerPid)
    await waitFor(() => third.out().includes('"r1"') && third.out().includes('world'))
    expect(third.out()).not.toContain('hello')
    expect(third.out().split('"echo":"world"')).toHaveLength(2)

    const exited = new Promise((resolve) => third.child.once('exit', resolve))
    third.child.stdin.end()
    await exited
    expect(alive(brokerPid)).toBe(false)
    // Its pid may name another process now: nothing signals it any more.
    expect(third.child.kill('SIGTERM')).toBe(false)
    expect(readdirSync(recordDir)).toEqual([])
  }, 45_000)

  // Real processes: tsx compiles the broker on first start, which can take seconds.
  it('claims nothing it cannot prove, so recovery stops the owner as today', async () => {
    let enabled = true
    const recordDir = setup(() => enabled)
    const live = spawnClaude(tempDir())
    await waitFor(() => live.out().includes('"r2"'), 15_000)
    pids.add(Number(/"claude":(\d+)/.exec(live.out())?.[1]))
    const brokerPid = live.child.pid ?? -1
    const adopt = { sessionId: 'sess', ownerPid: brokerPid, platform: 'darwin' as const }
    // Not handed off: the record has no mark, and the broker still has its first owner.
    await expect(forkChatSurviveAdopt(adopt)).resolves.toBe(false)
    await expect(forkChatSurviveAdopt({ ...adopt, ownerPid: brokerPid + 1 })).resolves.toBe(false)
    await expect(forkChatSurviveAdopt({ ...adopt, platform: 'linux' })).resolves.toBe(false)
    await expect(forkChatSurviveQuit('sess', { phase: 'ready', fence: 3 })).resolves.toBe(true)
    // A record that names another session, or a forged token, is refused.
    const [name] = readdirSync(recordDir)
    const path = join(recordDir, name ?? '')
    const saved = readFileSync(path, 'utf8')
    writeFileSync(path, saved.replace('"sess"', '"other"'))
    await expect(forkChatSurviveAdopt(adopt)).resolves.toBe(false)
    writeFileSync(path, saved.replace(/"token":"[^"]+"/, '"token":"forged"'))
    await expect(forkChatSurviveAdopt(adopt)).resolves.toBe(false)
    // So is one that does not say what its provider was launched with, or says it in the single
    // hash earlier releases saved.
    const { launch, ...unsaid } = JSON.parse(saved) as Record<string, unknown>
    expect(launch).toMatchObject({ v: 2 })
    writeFileSync(path, JSON.stringify(unsaid))
    await expect(forkChatSurviveAdopt(adopt)).resolves.toBe(false)
    writeFileSync(path, JSON.stringify({ ...unsaid, launch: 'a'.repeat(64) }))
    await expect(forkChatSurviveAdopt(adopt)).resolves.toBe(false)
    writeFileSync(path, saved)
    enabled = false
    await expect(forkChatSurviveAdopt(adopt)).resolves.toBe(false)
    expect(hasChatSurviveClaim('sess')).toBe(false)
    expect(alive(brokerPid)).toBe(true)
  }, 30_000)

  // Real processes: tsx compiles the broker on first start, which can take seconds.
  it('carries a chat over an app update: the next version adopts the same launch', async () => {
    setup()
    const cwd = tempDir()
    const first = spawnClaude(cwd, [], { ORCA_APP_VERSION: '1.4.0' })
    await waitFor(() => first.out().includes('"r2"'), 15_000)
    pids.add(Number(/"claude":(\d+)/.exec(first.out())?.[1]))
    await expect(forkChatSurviveQuit('sess', { phase: 'ready', fence: 3 })).resolves.toBe(true)
    const brokerPid = first.child.pid ?? -1
    const adopt = { sessionId: 'sess', ownerPid: brokerPid, platform: 'darwin' as const }
    await expect(forkChatSurviveAdopt(adopt)).resolves.toBe(true)
    const updated = spawnClaude(cwd, [], { ORCA_APP_VERSION: '1.5.0' })
    expect(updated.child.pid).toBe(brokerPid)
    expect(alive(brokerPid)).toBe(true)
    updated.child.stdin.write('still here\n')
    await waitFor(() => updated.out().includes('"echo":"still here"'))
  }, 30_000)

  // Real processes: tsx compiles the broker on first start, which can take seconds.
  it('removes the record of an owner it does not adopt once that owner is gone', async () => {
    const recordDir = setup()
    const live = spawnClaude(tempDir())
    await waitFor(() => live.out().includes('"r2"'), 15_000)
    pids.add(Number(/"claude":(\d+)/.exec(live.out())?.[1]))
    const brokerPid = live.child.pid ?? -1
    await expect(forkChatSurviveQuit('sess', { phase: 'ready', fence: 3 })).resolves.toBe(true)
    // As an earlier release left it: a record this one does not adopt.
    const [name] = readdirSync(recordDir)
    const path = join(recordDir, name ?? '')
    const saved = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    writeFileSync(path, JSON.stringify({ ...saved, launch: 'a'.repeat(64) }))
    const adopt = { sessionId: 'sess', ownerPid: brokerPid, platform: 'darwin' as const }
    await expect(forkChatSurviveAdopt(adopt)).resolves.toBe(false)
    // The record stays while its broker runs. Recovery then stops the owner, as this does.
    expect(readdirSync(recordDir)).toEqual([name])
    process.kill(brokerPid, 'SIGTERM')
    await waitFor(() => !alive(brokerPid))
    await waitFor(() => readdirSync(recordDir).length === 0)
  }, 30_000)

  // Real processes: tsx compiles the broker on first start, which can take seconds.
  it('BAD-946: a long command survives a restart whose account env differs from the launch', async () => {
    setClaudeSessionAccountPinsForTests(new ClaudeSessionAccountPins(join(tempDir(), 'pins.json')))
    setup()
    const cwd = tempDir()
    const marker = join(tempDir(), 'marker')
    // Started before account routing was ready: no account env at all.
    const first = spawnClaude(cwd, [], { MARKER_FILE: marker }, FAKE_CLAUDE_LONG_COMMAND)
    await waitFor(() => first.out().includes('"claude"'), 15_000)
    pids.add(Number(/"claude":(\d+)/.exec(first.out())?.[1]))
    first.child.stdin.write('{"type":"user","message":{"role":"user","content":"run it"}}\n')
    await waitFor(() => first.out().includes('"tool"'))
    pids.add(Number(/"tool":(\d+)/.exec(first.out())?.[1]))
    consume(first.child, first.out())
    await expect(forkChatSurviveQuit('sess', { phase: 'ready', fence: 3 })).resolves.toBe(true)
    expect(existsSync(marker)).toBe(false)
    const brokerPid = first.child.pid ?? -1

    // The next start launches with the account routing the first lacked.
    const adopt = { sessionId: 'sess', ownerPid: brokerPid, platform: 'darwin' as const }
    await expect(forkChatSurviveAdopt(adopt)).resolves.toBe(true)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const second = spawnClaude(
      cwd,
      [],
      {
        MARKER_FILE: marker,
        CLAUDE_CODE_OAUTH_TOKEN: 'fixture-token-not-real',
        CLAUDE_CONFIG_DIR: '/fixture/account-home',
        ORCA_CLAUDE_INJECTED_CONFIG_DIR: '/fixture/account-home'
      },
      FAKE_CLAUDE_LONG_COMMAND
    )
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
    // Adopted, not refused: the same broker, so the command was never stopped.
    expect(second.child.pid).toBe(brokerPid)
    await waitFor(() => existsSync(marker), 15_000)
    expect(readFileSync(marker, 'utf8')).toBe('done')
    expect(alive(brokerPid)).toBe(true)
  }, 45_000)

  // Real processes: tsx compiles the broker on first start, which can take seconds.
  it('BAD-974: a long command survives a restart whose launch names a new MCP config file', async () => {
    setup()
    const cwd = tempDir()
    const launchFolder = join(tempDir(), 'mcp-launch')
    const marker = join(tempDir(), 'marker')
    const servers = new Map([['fixture-tools', { type: 'http', url: 'http://127.0.0.1:9/mcp' }]])
    // As a bot chat's launch writes it: a file under a new name each start, same servers.
    // After `--`, so Node hands the flag to the script instead of taking it as its own.
    const configFor = async (id: string): Promise<string[]> => [
      '--',
      '--mcp-config',
      await writeLaunchMcpConfig(launchFolder, `${FORK_MCP_BOT_FILE_PREFIX}${id}`, servers)
    ]
    const env = { MARKER_FILE: marker }
    const firstArgs = await configFor('first-run')
    const first = spawnClaude(cwd, firstArgs, env, FAKE_CLAUDE_LONG_COMMAND)
    await waitFor(() => first.out().includes('"claude"'), 15_000)
    pids.add(Number(/"claude":(\d+)/.exec(first.out())?.[1]))
    first.child.stdin.write('{"type":"user","message":{"role":"user","content":"run it"}}\n')
    await waitFor(() => first.out().includes('"tool"'))
    pids.add(Number(/"tool":(\d+)/.exec(first.out())?.[1]))
    consume(first.child, first.out())
    await expect(forkChatSurviveQuit('sess', { phase: 'ready', fence: 3 })).resolves.toBe(true)
    const brokerPid = first.child.pid ?? -1

    const adopt = { sessionId: 'sess', ownerPid: brokerPid, platform: 'darwin' as const }
    expect(chatSurviveKeptWriter('sess')).toBe(false)
    await expect(forkChatSurviveAdopt(adopt)).resolves.toBe(true)
    // BAD-975: held for adoption, then adopted, the provider is the chat's kept writer.
    expect(chatSurviveKeptWriter('sess')).toBe(true)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const secondArgs = await configFor('second-run')
    expect(secondArgs[2]).not.toBe(firstArgs[2])
    const second = spawnClaude(cwd, secondArgs, env, FAKE_CLAUDE_LONG_COMMAND)
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
    expect(second.child.pid).toBe(brokerPid)
    expect(hasChatSurviveClaim('sess')).toBe(false)
    expect(chatSurviveKeptWriter('sess')).toBe(true)
    await waitFor(() => existsSync(marker), 15_000)
    expect(readFileSync(marker, 'utf8')).toBe('done')
    expect(alive(brokerPid)).toBe(true)
  }, 45_000)

  // Real processes: tsx compiles the broker on first start, which can take seconds.
  it('BAD-1057: an open that comes before recovery waits for the claim, then sees a kept writer', async () => {
    const recordDir = setup()
    const cwd = tempDir()
    // A chat nobody handed over is not waited for.
    await expect(waitForChatSurviveRecoveryAtOpen('sess', 5_000)).resolves.toBeUndefined()

    const first = spawnClaude(cwd, [], {}, FAKE_CLAUDE_LONG_COMMAND)
    await waitFor(() => first.out().includes('"claude"'), 15_000)
    pids.add(Number(/"claude":(\d+)/.exec(first.out())?.[1]))
    await expect(forkChatSurviveQuit('sess', { phase: 'ready', fence: 1 })).resolves.toBe(true)
    const brokerPid = first.child.pid ?? -1
    expect(readdirSync(recordDir).length).toBe(1)

    // The renderer opens the chat while recovery has not claimed the broker yet.
    let opened = false
    const open = waitForChatSurviveRecoveryAtOpen('sess', 20_000).then(() => {
      opened = true
    })
    // ast-grep-ignore: test-no-real-time-wait -- proves the open is still waiting; nothing signals it.
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(opened).toBe(false)
    expect(chatSurviveKeptWriter('sess')).toBe(false)

    const adopt = { sessionId: 'sess', ownerPid: brokerPid, platform: 'darwin' as const }
    await expect(forkChatSurviveAdopt(adopt)).resolves.toBe(true)
    expect(opened).toBe(false)
    noteChatSurviveRecoveryDone(['sess'])
    await open
    expect(chatSurviveKeptWriter('sess')).toBe(true)

    const second = spawnClaude(cwd, [], {}, FAKE_CLAUDE_LONG_COMMAND)
    expect(second.child.pid).toBe(brokerPid)
    const exited = new Promise((resolve) => second.child.once('exit', resolve))
    second.child.stdin.end()
    await exited
  }, 45_000)

  // Starts and adopts real provider processes.
  it('BAD-946: a chat an account move pinned is still not adopted into another account', async () => {
    const pins = new ClaudeSessionAccountPins(join(tempDir(), 'pins.json'))
    await pins.set('sess', 'account-b')
    setClaudeSessionAccountPinsForTests(pins)
    setup()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const cwd = tempDir()
    const first = spawnClaude(cwd, [], { CLAUDE_CONFIG_DIR: '/fixture/home-a' })
    await waitFor(() => first.out().includes('"r2"'), 15_000)
    pids.add(Number(/"claude":(\d+)/.exec(first.out())?.[1]))
    await expect(forkChatSurviveQuit('sess', { phase: 'ready', fence: 3 })).resolves.toBe(true)
    const brokerPid = first.child.pid ?? -1
    const adopt = { sessionId: 'sess', ownerPid: brokerPid, platform: 'darwin' as const }
    await expect(forkChatSurviveAdopt(adopt)).resolves.toBe(true)
    const refused = spawnClaude(cwd, [], { CLAUDE_CONFIG_DIR: '/fixture/home-b' })
    expect(await saidOnStderr(refused.child)).toContain('launch differs in: env:CLAUDE_CONFIG_DIR')
    expect(refused.out()).toBe('')
    expect(String(warn.mock.calls[0]?.[0])).not.toContain('/fixture/')
    warn.mockRestore()
    await waitFor(() => !alive(brokerPid))
  }, 30_000)

  // Real processes: tsx compiles the broker on first start, which can take seconds.
  it('stops a surviving provider launched otherwise than the next start would', async () => {
    const recordDir = setup()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const cwd = tempDir()
    const first = spawnClaude(cwd, ['model-old'])
    await waitFor(() => first.out().includes('"r2"'), 15_000)
    pids.add(Number(/"claude":(\d+)/.exec(first.out())?.[1]))
    await expect(forkChatSurviveQuit('sess', { phase: 'ready', fence: 3 })).resolves.toBe(true)
    const brokerPid = first.child.pid ?? -1
    const adopt = { sessionId: 'sess', ownerPid: brokerPid, platform: 'darwin' as const }
    await expect(forkChatSurviveAdopt(adopt)).resolves.toBe(true)
    // Another model: the start is refused while the old provider stops, then spawns as today.
    // BAD-1652: checked off the spawn path; none of the old provider's output reaches the chat.
    const refused = spawnClaude(cwd, ['model-new'])
    expect(await saidOnStderr(refused.child)).toContain('launch differs in: arg:-e')
    expect(refused.out()).toBe('')
    expect(hasChatSurviveClaim('sess')).toBe(false)
    // The refusal says which launch part differs, by name only.
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain('launch differs in: arg:-e')
    expect(String(warn.mock.calls[0]?.[0])).not.toContain('model-')
    warn.mockRestore()
    await waitFor(() => !alive(brokerPid))
    // Its record goes with it, not at the next app start.
    await waitFor(() => readdirSync(recordDir).length === 0)
    await waitFor(() => {
      try {
        return spawnClaude(cwd, ['model-new']).child.pid !== brokerPid
      } catch {
        return false
      }
    })
  }, 30_000)

  /** BAD-1652: a chat launched with an MCP config file, handed off at quit and claimed by the
   *  next instance; its next start reads the file through the test reader. */
  async function handedOffWithConfig(): Promise<{
    cwd: string
    args: string[]
    env: Record<string, string>
    marker: string
    brokerPid: number
    recordDir: string
  }> {
    const recordDir = setup()
    const cwd = tempDir()
    const config = join(tempDir(), 'mcp.json')
    writeFileSync(config, '{"mcpServers":{}}')
    const marker = join(tempDir(), 'input')
    const env = { MARKER_FILE: marker }
    // After `--`, so Node hands the flag to the script instead of taking it as its own.
    const args = ['--', '--mcp-config', config]
    const first = spawnClaude(cwd, args, env, FAKE_CLAUDE_MARKS_INPUT)
    await waitFor(() => first.out().includes('"r1"'), 15_000)
    pids.add(Number(/"claude":(\d+)/.exec(first.out())?.[1]))
    await expect(forkChatSurviveQuit('sess', { phase: 'ready', fence: 3 })).resolves.toBe(true)
    const brokerPid = first.child.pid ?? -1
    const adopt = { sessionId: 'sess', ownerPid: brokerPid, platform: 'darwin' as const }
    await expect(forkChatSurviveAdopt(adopt)).resolves.toBe(true)
    return { cwd, args, env, marker, brokerPid, recordDir }
  }

  // Real processes: tsx compiles the broker on first start, which can take seconds.
  it('BAD-1652: holds input and replayed output until the launch check has read its files, then passes both in order', async () => {
    const kept = await handedOffWithConfig()
    const reads = Promise.withResolvers<void>()
    setChatSurviveLaunchFileReadForTests(async (path) => {
      await reads.promise
      return readFile(path)
    })
    const second = spawnClaude(kept.cwd, kept.args, kept.env, FAKE_CLAUDE_MARKS_INPUT)
    expect(second.child.pid).toBe(kept.brokerPid)
    second.child.stdin.write('hello\n')
    // ast-grep-ignore: test-no-real-time-wait -- proves nothing passes while the check is held; nothing signals it.
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(second.out()).toBe('')
    expect(existsSync(kept.marker)).toBe(false)
    expect(alive(kept.brokerPid)).toBe(true)
    reads.resolve()
    await waitFor(() => second.out().includes('"echo":"hello"'))
    expect(readFileSync(kept.marker, 'utf8')).toBe('hello\n')
    // Nothing was consumed before the quit: all of it replays, in the order the provider said
    // it, then the answer to what this start sent.
    const out = second.out()
    expect(out.startsWith('{"type":"system"')).toBe(true)
    expect(out.indexOf('"type":"system"')).toBeLessThan(out.indexOf('"r1"'))
    expect(out.indexOf('"r1"')).toBeLessThan(out.indexOf('"echo":"hello"'))
    expect(alive(kept.brokerPid)).toBe(true)
  }, 45_000)

  for (const { name, reader, said } of [
    {
      name: 'a read that fails',
      reader: async (): Promise<Buffer> => {
        throw new Error('EACCES: fixture')
      },
      said: 'launch differs in: arg:--mcp-config'
    },
    {
      name: 'a read that never finishes',
      reader: (): Promise<Buffer> => new Promise<Buffer>(() => {}),
      said: 'its launch files could not be read in time'
    }
  ]) {
    // Real processes: tsx compiles the broker on first start, which can take seconds.
    it(`BAD-1652: stops the surviving provider on ${name}, and nothing it said or was sent passes`, async () => {
      const kept = await handedOffWithConfig()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      setChatSurviveLaunchFileReadForTests(reader)
      setChatSurviveAdoptionCheckMsForTests(500)
      const second = spawnClaude(kept.cwd, kept.args, kept.env, FAKE_CLAUDE_MARKS_INPUT)
      expect(second.child.pid).toBe(kept.brokerPid)
      second.child.stdin.write('hello\n')
      expect(await saidOnStderr(second.child)).toContain(said)
      await waitFor(() => !alive(kept.brokerPid))
      expect(second.out()).toBe('')
      expect(existsSync(kept.marker)).toBe(false)
      expect(hasChatSurviveClaim('sess')).toBe(false)
      await waitFor(() => readdirSync(kept.recordDir).length === 0)
      warn.mockRestore()
    }, 45_000)
  }
})
