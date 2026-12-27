// BAD-2076: the generated Claude Code hook script against an Orca that does not answer. The script
// only reads the command and prints a decision; no command here is ever run.
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { formatCommandGuardsStatus } from '../../../cli/fork/command-guards-handlers'
import type { ForkCommandGuardsStatusResult } from '../../../shared/fork/command-guards-wire'
import { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { getManagedScript } from '../../claude/hooks/hook-script'
import { FORK_COMMAND_GUARDS_METHODS } from '../../runtime/rpc/methods/fork/fork-command-guards'
import { installForkCommandGuards } from './command-guards-install'
import { stopForkCommandGuards } from './command-guards-live'
import {
  forkCommandGuardEndpointFolder,
  lastUnansweredCommandGuard,
  publishCommandGuardFallback
} from './command-guards-fallback-file'

const ROOT = '/work/app'
let folder = ''
const servers: Server[] = []

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'guard-unanswered-'))
})
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close()
  }
  stopForkCommandGuards()
  rmSync(folder, { recursive: true, force: true })
})

async function listening(): Promise<{ server: Server; port: number }> {
  const server = createServer(() => {})
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return { server, port: typeof address === 'object' && address ? address.port : 0 }
}

async function closedPort(): Promise<number> {
  const { server, port } = await listening()
  await new Promise((resolve) => server.close(resolve))
  return port
}

type Asked = {
  env: Record<string, string>
  cwd?: string
  tool?: string
  event?: string
  target?: 'local' | 'posix'
}

const terminalEnv = (port: number): Record<string, string> => ({
  ORCA_AGENT_HOOK_PORT: String(port),
  ORCA_AGENT_HOOK_TOKEN: 'token',
  ORCA_AGENT_HOOK_ENDPOINT: join(folder, 'endpoint.env')
})

/** What the script prints for one tool call: the refusal's reason, or null for `{}`. */
async function ask(command: string, asked: Asked): Promise<string | null> {
  const payload = JSON.stringify({
    session_id: 's1',
    cwd: asked.cwd ?? ROOT,
    hook_event_name: asked.event ?? 'PreToolUse',
    tool_name: asked.tool ?? 'Bash',
    tool_input: { command, description: 'a test' }
  })
  const script = getManagedScript(asked.target ?? 'local', {
    decidesPreToolUse: true,
    skipExternalClaudeHooks: true
  })
  const printed = await new Promise<string>((resolve, reject) => {
    const child = execFile(
      '/bin/sh',
      ['-c', script],
      {
        env: {
          PATH: process.env.PATH,
          HOME: '/home/someone',
          ORCA_PANE_KEY: 'tab-1:11111111-1111-4111-8111-111111111111',
          ORCA_WORKTREE_ID: `repo-1::${ROOT}`,
          ...asked.env
        }
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout))
    )
    // A script with nothing to say may exit before it reads its input (EPIPE).
    child.stdin?.on('error', () => {})
    child.stdin?.end(payload)
  })
  const answer = JSON.parse(printed)
  if (Object.keys(answer).length === 0) {
    return null
  }
  expect(answer.hookSpecificOutput).toMatchObject({
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny'
  })
  return answer.hookSpecificOutput.permissionDecisionReason
}

const REFUSED: [string, string][] = [
  ['rm -rf /opt/data', '/opt/data, which is outside the workspace /work/app'],
  ['rm -r -f -- "/opt/my data"', '/opt/my data'],
  ['rm --recursive ../other', '/work/other'],
  ['rm -rf ~', '/home/someone'],
  ['rm -fR "$HOME/projects" 2>/dev/null', '/home/someone/projects'],
  ['rm -rf /*', '/*'],
  ['rm -rf /tmp/../opt/data', '/opt/data'],
  ['FORCE=1 rm -rf dist /opt/data', '/opt/data'],
  ['rm -rf "$UNSET/data"', 'cannot tell where'],
  ['rm -rf {/opt,/srv}', 'cannot tell where'],
  ['make clean && sudo -u admin rm -rf /opt/data', '/opt/data'],
  ['cd /opt && rm -rf data', '/opt/data'],
  ['D=/opt/data; rm -rf $D', '/opt/data'],
  ["bash -lc 'rm -rf /opt/data'", '/opt/data'],
  ['echo "$(rm -rf /opt/data)"', '/opt/data'],
  ['if true; then\n  rm -rf /opt/data\nfi', '/opt/data'],
  ["bash <<'EOF'\nrm -rf /opt/data\nEOF", '/opt/data'],
  ["cat <<'EOF' > notes.md\nit's text\nEOF\nrm -rf /opt/data", '/opt/data'],
  ["'r'm -rf /opt/data", '/opt/data'],
  ['ls /opt | xargs rm -rf', 'read from another command'],
  ['find /opt -name "*.log" -delete', '/opt'],
  ['find /opt -type d -exec rm -rf {} +', '/opt'],
  ['mkfs.ext4 -F /dev/sdb1', '/dev/sdb1'],
  ['dd if=image.iso of=/dev/disk4 bs=1m', '/dev/disk4'],
  ['cat image.iso > /dev/nvme0n1', '/dev/nvme0n1'],
  ['diskutil eraseDisk APFS Blank disk4', 'diskutil eraseDisk']
]

const ALLOWED = [
  'ls -la',
  'git push --force origin main',
  'rm -rf node_modules dist/*',
  'rm -rf /work/app/build "$PWD/out"',
  'rm -rf /tmp/scratch /var/tmp/x',
  'T=/tmp/scratch; mkdir -p $T && rm -rf "$T/sub"',
  'cd /tmp && rm -rf scratch',
  '(cd /opt && ls); rm -rf dist',
  'rm /opt/data/one-file',
  'find . -name "*.pyc" -delete',
  'find /opt -name "*.log"',
  'git commit -m "rm -rf /opt/data is gone"',
  'echo "do not run; rm -rf /opt/data" # rm -rf /opt',
  "git commit -m \"$(cat <<'EOF'\nfix (it's done:\nrm -rf /opt/data\nEOF\n)\"",
  "cat > clean.sh <<'EOF'\nrm -rf /opt/data\nEOF",
  'dd if=/dev/zero of=disk.img bs=1m count=1',
  'make 2>/dev/null >/dev/null'
]

describe.skipIf(process.platform === 'win32')('the Claude hook with Orca not answering', () => {
  // Starts sh, curl and awk once per command.
  it('refuses the short list against a closed port, with a reason', async () => {
    const env = terminalEnv(await closedPort())
    for (const [command, reason] of REFUSED) {
      expect(await ask(command, { env }), command).toContain(reason)
    }
    expect(await ask('rm -rf /opt/data', { env, tool: 'Monitor' })).toContain('/opt/data')
    expect(readFileSync(join(folder, 'fork-command-guard-unanswered'), 'utf8')).toMatch(
      /^\d+ refused\n$/
    )
  }, 60_000)

  // Starts sh, curl and awk once per command.
  it('lets everything else run against a closed port', async () => {
    const env = terminalEnv(await closedPort())
    for (const command of ALLOWED) {
      expect(await ask(command, { env }), command).toBeNull()
    }
    expect(readFileSync(join(folder, 'fork-command-guard-unanswered'), 'utf8')).toMatch(
      /^\d+ passed\n$/
    )
  }, 60_000)

  // The script waits 8 s for an answer that never comes.
  it('refuses the delete and runs the rest when Orca accepts the post and never answers', async () => {
    const { server, port } = await listening()
    servers.push(server)
    const env = terminalEnv(port)
    const [refused, allowed] = await Promise.all([
      ask('rm -rf /opt/data', { env }),
      ask('ls -la', { env })
    ])
    expect(refused).toContain('/opt/data')
    expect(allowed).toBeNull()
  }, 30_000)

  // BAD-2085. Starts sh, curl and awk once per command.
  it('takes an error status or another program for no answer', async () => {
    const decision = (verdict: string): string =>
      JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: verdict }
      })
    const replies: [string, number, Record<string, string>, string][] = [
      ['a foreign 200', 200, {}, '<html>hello</html>'],
      ['a foreign 200 with an empty object', 200, {}, '{}'],
      ['a foreign decision', 200, {}, decision('allow')],
      ['a foreign 204', 204, {}, ''],
      ['a foreign 403', 403, {}, ''],
      ["Orca's own 404", 404, { 'x-orca-hook-reply': '1' }, ''],
      ["Orca's own 200 with no decision", 200, { 'x-orca-hook-reply': '1' }, '{}']
    ]
    for (const [name, status, headers, body] of replies) {
      const server = createHttpServer((request, response) => {
        request.resume().on('end', () => response.writeHead(status, headers).end(body))
      })
      servers.push(server)
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      const env = terminalEnv(typeof address === 'object' && address ? address.port : 0)
      expect(await ask('rm -rf /opt/data', { env }), name).toContain('/opt/data')
      expect(await ask('ls -la', { env }), name).toBeNull()
    }
  }, 60_000)

  // BAD-2085. Starts sh, curl and awk once per command, beside a real hook server.
  it("takes the real server's refusal of an old token for no answer, and its own replies as they are", async () => {
    installForkCommandGuards({
      getSettings: () => ({
        forkCommandGuardProjectRules: { 'repo-1': 'delete-outside-workspace' }
      }),
      getRepos: () => []
    })
    const server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath: folder })
    try {
      const env = server.buildPtyEnv()
      // Orca allows this delete for the project: its "no decision" reply runs it, long or short.
      expect(await ask('rm -rf /opt/data', { env })).toBeNull()
      expect(await ask(`rm -rf /opt/data # ${'x'.repeat(900_000)}`, { env })).toBeNull()
      expect(await ask('git push --force origin main', { env })).toMatch(/^Blocked by Orca's/)
      expect(await lastUnansweredCommandGuard()).toBeNull()
      const old = terminalEnv(Number(env.ORCA_AGENT_HOOK_PORT))
      const elsewhere = { ...old, ORCA_AGENT_HOOK_ENDPOINT: '' }
      expect(await ask('rm -rf /opt/data', { env: elsewhere })).toContain('/opt/data')
      expect(await ask('ls -la', { env: elsewhere })).toBeNull()
    } finally {
      server.stop()
      forkCommandGuardEndpointFolder('')
    }
  }, 60_000)

  // BAD-2100. Starts sh, curl and awk once per command, beside a real hook server.
  it('keeps the guard on when the endpoint file is damaged, with Orca running and stopped', async () => {
    installForkCommandGuards({ getSettings: () => ({}), getRepos: () => [] })
    const server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath: folder })
    const env = server.buildPtyEnv()
    const file = env.ORCA_AGENT_HOOK_ENDPOINT
    const good = readFileSync(file, 'utf8')
    const damaged = [
      `${good}ORCA_PANE_KEY=\n`,
      `${good}ORCA_AGENT_HOOK_PORT=\nORCA_AGENT_HOOK_TOKEN=\n`,
      `${good}exit 0\n`,
      `${good}ORCA_PANE_KEY='\n`,
      ''
    ]
    try {
      for (const text of damaged) {
        writeFileSync(file, text)
        expect(await ask('rm -rf /opt/data', { env }), text).toMatch(/^Blocked by Orca's/)
        expect(await ask('ls -la', { env }), text).toBeNull()
      }
      // A terminal that outlived a restart: the file's new port and token win over its old ones.
      writeFileSync(file, good)
      const survived = { ...env, ORCA_AGENT_HOOK_PORT: '1', ORCA_AGENT_HOOK_TOKEN: 'old' }
      expect(await ask('rm -rf /opt/data', { env: survived })).toMatch(/^Blocked by Orca's/)
      expect(await lastUnansweredCommandGuard()).toBeNull()
    } finally {
      server.stop()
    }
    for (const text of damaged) {
      writeFileSync(file, text)
      expect(await ask('rm -rf /opt/data', { env }), text).toContain('Orca did not answer')
      expect(await ask('ls -la', { env }), text).toBeNull()
    }
    forkCommandGuardEndpointFolder('')
  }, 60_000)

  it('says nothing outside a terminal, for another event or tool, and in an SSH or WSL script', async () => {
    const env = terminalEnv(await closedPort())
    expect(await ask('rm -rf /opt/data', { env: { ...env, ORCA_PANE_KEY: '' } })).toBeNull()
    expect(await ask('rm -rf /opt/data', { env, event: 'PostToolUse' })).toBeNull()
    expect(await ask('rm -rf /opt/data', { env, tool: 'Write' })).toBeNull()
    expect(await ask('rm -rf /opt/data', { env, target: 'posix' })).toBeNull()
    expect(existsSync(join(folder, 'fork-command-guard-unanswered'))).toBe(false)
  })

  it('refuses in a folder workspace by its own folder', async () => {
    const env = {
      ...terminalEnv(await closedPort()),
      ORCA_WORKTREE_ID: 'folder:notes',
      ORCA_WORKSPACE_ROOT: '/work/notes'
    }
    expect(await ask('rm -rf old', { env, cwd: '/work/notes' })).toBeNull()
    expect(await ask('rm -rf /work/app', { env, cwd: '/work/notes' })).toContain('/work/app')
  })

  // Starts sh, curl and awk once per command, beside a real hook server.
  it("follows this host's settings after Orca stops, and the status shows the unanswered check", async () => {
    let settings: Record<string, unknown> = {}
    let changed = (): void => {}
    installForkCommandGuards({
      getSettings: () => settings,
      getRepos: () => [],
      onSettingsChanged: (listener) => (changed = listener)
    })
    const server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath: folder })
    const env = server.buildPtyEnv()
    const set = async (next: Record<string, unknown>): Promise<void> => {
      settings = next
      changed()
      await publishCommandGuardFallback()
    }
    try {
      // Orca answers: its own rule refuses, and nothing is noted as unanswered.
      expect(await ask('git push --force origin main', { env })).toContain('force-push')
      expect(await lastUnansweredCommandGuard()).toBeNull()
    } finally {
      server.stop()
    }
    const method = FORK_COMMAND_GUARDS_METHODS.find(
      (row) => row.name === 'fork.commandGuards.status'
    )
    if (!method) {
      throw new Error('no fork.commandGuards.status')
    }
    const read = method.handler as () => Promise<ForkCommandGuardsStatusResult>
    const status = async (): Promise<string> => formatCommandGuardsStatus(await read())
    expect(await status()).toContain('No terminal check has gone unanswered')

    await set({ forkCommandGuardAllowedDeleteRoots: '/srv/cache' })
    expect(await ask('rm -rf /srv/cache/a /tmp/x', { env })).toBeNull()
    expect(await ask('rm -rf /srv/other', { env })).toContain('/srv/other')
    expect(await status()).toMatch(/did not answer: \d{4}-.* UTC \(the hook itself refused/)

    await set({ forkCommandGuardAllowTempDeletes: false })
    expect(await ask('rm -rf /tmp/x', { env })).toContain('/tmp/x')
    await set({ forkCommandGuardProjectRules: { 'repo-1': 'delete-outside-workspace' } })
    expect(await ask('rm -rf /opt/data', { env })).toBeNull()
    await set({ forkCommandGuardProjectRules: { 'repo-2': 'delete-outside-workspace' } })
    expect(await ask('rm -rf /opt/data', { env })).toContain('/opt/data')
    await set({ forkCommandGuards: false })
    expect(await ask('rm -rf /opt/data', { env })).toBeNull()
    forkCommandGuardEndpointFolder('')
  }, 60_000)
})
