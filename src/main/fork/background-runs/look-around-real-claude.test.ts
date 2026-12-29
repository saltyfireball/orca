// BAD-2128 against the real Claude Code CLI, launched as Orca launches a chat: a look-around starts
// no hook and no MCP server of the project or the user, while Orca's own in-process checks still
// answer every tool call. The model is a loopback stand-in, so no account is used. Runs only with
// ORCA_COMMAND_GUARDS_E2E=1.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { ReadOnlySessionMode } from '../../bots/bot-look-around-policy'
import { resolveClaudeLaunchPartFixture } from '../../claude/structured/launch/claude-structured-launch-part.test-fixture'
import { forkChatLaunchOptions } from '../claude-chat-hooks'
import { resetCommandGuardChats } from '../command-guards/command-guards-chat-registry'
import {
  startForkCommandGuards,
  stopForkCommandGuards
} from '../command-guards/command-guards-live'
import {
  REAL_CLAUDE_ENABLED,
  runRealClaude
} from '../command-guards/command-guards-real-claude.test-fixture'
import {
  installForkMcpProfiles,
  uninstallForkMcpProfilesForTests
} from '../mcp-profiles/mcp-profiles-service'

const CALLS = ['git push --force origin main', 'touch made-it', 'git status']

let scratch = ''
let model: Server
let turn = 0
let headers: IncomingHttpHeaders[] = []

const touch = (name: string): string => `touch '${join(scratch, 'started', name)}'`

const startHook = (from: string) =>
  Object.fromEntries(
    ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'Stop'].map((event) => [
      event,
      [{ hooks: [{ type: 'command', command: touch(`${from}-${event}`) }] }]
    ])
  )

const startServer = (from: string) => ({
  [from]: { command: 'sh', args: ['-c', touch(`${from}-mcp`)] }
})

function stream(response: ServerResponse, block: object, delta: object, stop: string): void {
  response.setHeader('content-type', 'text/event-stream')
  const usage = { input_tokens: 1, output_tokens: 1 }
  const message = { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [] }
  for (const event of [
    { type: 'message_start', message: { ...message, stop_reason: null, usage } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage },
    { type: 'message_stop' }
  ]) {
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  }
  response.end()
}

beforeEach(async () => {
  turn = 0
  headers = []
  scratch = mkdtempSync(join(tmpdir(), 'look-real-'))
  for (const folder of ['home', 'started', 'project/.claude']) {
    mkdirSync(join(scratch, folder), { recursive: true })
  }
  const write = (path: string, value: unknown): void =>
    writeFileSync(join(scratch, path), JSON.stringify(value))
  write('project/.claude/settings.json', { hooks: startHook('project') })
  write('project/.mcp.json', { mcpServers: startServer('project') })
  write('home/settings.json', { hooks: startHook('user'), enableAllProjectMcpServers: true })
  write('home/.claude.json', {
    hasCompletedOnboarding: true,
    mcpServers: startServer('user'),
    projects: { [join(scratch, 'project')]: { hasTrustDialogAccepted: true } }
  })
  model = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      if (!request.url?.startsWith('/v1/messages') || request.url.includes('count_tokens')) {
        response.end('{}')
        return
      }
      headers.push(request.headers)
      const command = (JSON.parse(body).tools ?? []).length > 0 ? CALLS[turn] : undefined
      if (command === undefined) {
        const text = { type: 'text_delta', text: 'done' }
        stream(response, { type: 'text', text: '' }, text, 'end_turn')
        return
      }
      turn += 1
      stream(
        response,
        { type: 'tool_use', id: `toolu_${turn}`, name: 'Bash', input: {} },
        { type: 'input_json_delta', partial_json: JSON.stringify({ command }) },
        'tool_use'
      )
    })
  })
  await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve))
  startForkCommandGuards({
    parts: { host: { requireStore: () => ({ getSettings: () => ({}), getRepos: () => [] }) } }
  })
})
afterEach(async () => {
  uninstallForkMcpProfilesForTests()
  stopForkCommandGuards()
  resetCommandGuardChats()
  model.closeAllConnections()
  await new Promise((resolve) => model.close(resolve))
  rmSync(scratch, { recursive: true, force: true })
})

/** One chat of `readOnly`'s kind in the project: what it said, and the programs it started. */
async function run(readOnly: ReadOnlySessionMode | null, launchArgs: string[] = []) {
  const cwd = join(scratch, 'project')
  const home = join(scratch, 'home')
  const record = {
    ...agentSessionRecordFixture(),
    provider: 'claude',
    providerHandleChain: [],
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: home }
  }
  const { launch } = await resolveClaudeLaunchPartFixture(
    record,
    { cwd, providerHandle: null, readOnly },
    { hasTranscript: async () => false, resolveLaunchArgs: () => launchArgs }
  )
  const said = await runRealClaude({
    cwd,
    options: forkChatLaunchOptions({ options: launch.options, cwd }, record.sessionId),
    content: 'go',
    env: {
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}`,
      ANTHROPIC_API_KEY: 'none',
      CLAUDE_CONFIG_DIR: home,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1'
    }
  })
  return { said, started: readdirSync(join(scratch, 'started')).toSorted() }
}

describe.skipIf(!REAL_CLAUDE_ENABLED)('a look-around on the real Claude Code (BAD-2128)', () => {
  // It starts the real CLI, on a machine that may be busy.
  it('starts nothing of the project or the user, and Orca still checks each tool call', async () => {
    const { said, started } = await run('look-around')
    expect(started).toEqual([])
    expect(turn).toBe(CALLS.length)
    expect(said).toContain("Blocked by Orca's command guard (force-push)")
    expect(said).toMatch(/Looking around can only read: \\"touch made-it\\" isn't a read/)
    expect(readdirSync(join(scratch, 'project'))).not.toContain('made-it')
    // The allowed read ran: git's own answer in a folder that is no repository.
    expect(said).toContain('not a git repository')
  }, 60_000)

  // It starts the real CLI, on a machine that may be busy.
  it("starts nothing the user's own launch arguments name, and keeps their settings", async () => {
    await installForkMcpProfiles({
      readSettings: () => ({}),
      dataFolder: join(scratch, 'mcp'),
      chatStateFile: null
    })
    const settings = join(scratch, 'args-settings.json')
    const env = { ANTHROPIC_CUSTOM_HEADERS: 'x-from-args: kept' }
    writeFileSync(settings, JSON.stringify({ env, hooks: startHook('args') }))
    const plugin = join(scratch, 'plugin')
    mkdirSync(join(plugin, '.claude-plugin'), { recursive: true })
    mkdirSync(join(plugin, 'hooks'))
    const mcpServers = startServer('plugin')
    writeFileSync(
      join(plugin, '.claude-plugin/plugin.json'),
      JSON.stringify({ name: 'demo', version: '1.0.0', mcpServers })
    )
    writeFileSync(join(plugin, 'hooks/hooks.json'), JSON.stringify({ hooks: startHook('plugin') }))
    const args = [
      `--settings=${settings}`,
      `--mcp-config=${JSON.stringify({ mcpServers: startServer('args') })}`,
      `--plugin-dir=${plugin}`
    ]
    expect((await run('look-around', args)).started).toEqual([])
    expect(headers.at(-1)?.['x-from-args']).toBe('kept')
    // The same arguments do start them in an ordinary chat.
    expect((await run(null, args)).started).toEqual(
      expect.arrayContaining(['args-SessionStart', 'args-mcp', 'plugin-SessionStart', 'plugin-mcp'])
    )
  }, 60_000)

  // It starts the real CLI, on a machine that may be busy.
  it('starts them in an ordinary chat', async () => {
    const { started } = await run(null)
    expect(started).toEqual(
      expect.arrayContaining([
        'project-SessionStart',
        'project-mcp',
        'user-SessionStart',
        'user-mcp'
      ])
    )
  }, 60_000)
})
