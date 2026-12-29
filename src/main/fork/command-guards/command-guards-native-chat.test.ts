// Proof for COMMAND_GUARD_SURFACE_PROOFS 'native-chat' and 'chat-worker' (BAD-764): a Claude chat
// run through the real session host, connection and Agent SDK, whose fake CLI asks the SDK's
// PreToolUse hook about a force push to the default branch. The deny reaches the CLI and the block
// is audited. command-guards-real-claude.test.ts runs the same against the real CLI.
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ensureTestStructuredAgentSessionHost as ensureStructuredAgentSessionHost } from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { stopStructuredAgentSessionRuntime } from '../../runtime/agent-session/installation/structured-agent-session-runtime'
import {
  mintStructuredWorkerHandle,
  structuredWorkerIdentities
} from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { CLAUDE_SHELL_TOOLS } from '../../../shared/fork/command-guards-shell-tools'
import { listCommandGuardAudit } from './command-guards-audit'
import {
  askGuardChat,
  attachGuardChat,
  guardHostDeps,
  type GuardToolCall
} from './command-guards-chat.test-fixture'
import { resetCommandGuardChats } from './command-guards-chat-registry'
import { startForkCommandGuards, stopForkCommandGuards } from './command-guards-live'
import { forkCommandGuardStatus } from './command-guards-status'

type Frame = Record<string, unknown>
const asFrame = (value: unknown): Frame =>
  typeof value === 'object' && value !== null ? { ...value } : {}
const child = (value: unknown, key: string): Frame => asFrame(asFrame(value)[key])

let scratch: string
let state: string
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'guard-chat-'))
  state = mkdtempSync(join(tmpdir(), 'guard-chat-state-'))
  execFileSync('git', ['init', '-q', '-b', 'main', scratch])
  process.env.GUARD_FAKE_ANSWER_FILE = join(scratch, 'hook-answer.jsonl')
})
afterAll(() => {
  delete process.env.GUARD_FAKE_ANSWER_FILE
  rmSync(scratch, { recursive: true, force: true })
  rmSync(state, { recursive: true, force: true })
})
beforeEach(() => {
  resetCommandGuardChats()
  structuredWorkerIdentities.clear()
  rmSync(join(scratch, 'hook-answer.jsonl'), { force: true })
  startForkCommandGuards({
    parts: { host: { requireStore: () => ({ getSettings: () => ({}), getRepos: () => [] }) } }
  })
})
afterEach(async () => {
  stopForkCommandGuards()
  await stopStructuredAgentSessionRuntime()
})

/** Runs one chat on a stand-in CLI that asks the PreToolUse hook about a force push; returns the answer. */
async function forceTheHook(
  session: string,
  workspaceId?: string,
  asked: string | GuardToolCall = 'git push --force origin main'
): Promise<unknown> {
  const host = await ensureStructuredAgentSessionHost(guardHostDeps({ state, scratch }))
  if (!host.loadedSessionIds().includes(session)) {
    await attachGuardChat(host, session, state, workspaceId)
  }
  return askGuardChat(host, session, asked)
}

describe('command guard proof: native chat', () => {
  it('denies and audits a force push to the default branch', async () => {
    const before = listCommandGuardAudit(500).length
    const reply = await forceTheHook(`chat-${randomUUID()}`)
    const output = child(reply, 'hookSpecificOutput')
    expect(output.permissionDecision).toBe('deny')
    expect(String(output.permissionDecisionReason)).toContain('command guard (force-push)')
    expect(listCommandGuardAudit(500)).toHaveLength(before + 1)
    expect(listCommandGuardAudit(1)[0]).toMatchObject({
      agent: 'claude',
      surface: 'native-chat',
      rule: 'force-push',
      command: 'git push --force origin main'
    })
    expect(
      forkCommandGuardStatus([]).surfaces?.find((row) => row.surface === 'native-chat')
    ).toMatchObject({
      guarded: true,
      chats: { guarded: 1, unguarded: 0 }
    })
  })

  it('denies and audits a force push from a chat in a folder workspace', async () => {
    const reply = await forceTheHook(`chat-${randomUUID()}`, 'folder:notes')
    expect(child(reply, 'hookSpecificOutput').permissionDecision).toBe('deny')
    expect(listCommandGuardAudit(1)[0]).toMatchObject({
      surface: 'native-chat',
      rule: 'force-push',
      workspaceId: 'folder:notes'
    })
  })

  it('lets the call of a host that never starts the guards through, and shows its chat as unguarded', async () => {
    stopForkCommandGuards(200)
    const before = listCommandGuardAudit(500).length
    const reply = await forceTheHook(`chat-${randomUUID()}`)
    expect(JSON.stringify(reply)).not.toContain('deny')
    expect(listCommandGuardAudit(500)).toHaveLength(before)
    const surface = forkCommandGuardStatus([]).surfaces?.find(
      (row) => row.surface === 'native-chat'
    )
    expect(surface).toMatchObject({ guarded: false, chats: { guarded: 0, unguarded: 1 } })
  })
})

describe('shell commands of other Claude tools in a native chat', () => {
  const force = 'git push --force origin main'

  it.each(CLAUDE_SHELL_TOOLS)('reads the command of %s', async (tool) => {
    const session = `chat-${randomUUID()}`
    const reply = await forceTheHook(session, undefined, {
      tool,
      input: { command: force, description: 'push', timeout_ms: 1000 }
    })
    expect(child(reply, 'hookSpecificOutput').permissionDecision).toBe('deny')
    expect(listCommandGuardAudit(1)[0]).toMatchObject({ rule: 'force-push', command: force })
  })

  it('lets an ordinary Monitor command, a WebSocket watch and another tool through', async () => {
    for (const call of [
      { tool: 'Monitor', input: { command: 'tail -f build.log', description: 'log' } },
      { tool: 'Monitor', input: { ws: { url: 'wss://example.com' }, description: 'feed' } },
      { tool: 'Write', input: { file_path: 'notes.md', content: force } }
    ]) {
      expect(await forceTheHook(`chat-${randomUUID()}`, undefined, call)).not.toMatchObject({
        hookSpecificOutput: { permissionDecision: 'deny' }
      })
    }
  })
})

describe('heredocs in a native chat (BAD-785)', () => {
  it('lets a heredoc with a quote in its body through', async () => {
    const before = listCommandGuardAudit(500).length
    const reply = await forceTheHook(
      `chat-${randomUUID()}`,
      undefined,
      "cat > notes.md <<'EOF'\nit's a `quoted` note\nEOF"
    )
    expect(JSON.stringify(reply)).not.toContain('deny')
    expect(listCommandGuardAudit(500)).toHaveLength(before)
  })

  it('denies a heredoc fed to bash that breaks a rule', async () => {
    const reply = await forceTheHook(
      `chat-${randomUUID()}`,
      undefined,
      "bash <<'EOF'\ngit push --force origin main\nEOF"
    )
    expect(child(reply, 'hookSpecificOutput').permissionDecision).toBe('deny')
    expect(listCommandGuardAudit(1)[0]).toMatchObject({
      rule: 'force-push',
      surface: 'native-chat'
    })
  })

  // BAD-1442: a wrapper option that takes a value, and the wrapper limit, through the chat's hook.
  it.each([
    ['timeout --kill-after 5 10 git push --force origin main', 'force-push'],
    ['sudo --user=dev git push --force origin main', 'force-push'],
    [`${'nohup '.repeat(13)}git push --force origin main`, 'unreadable-command'],
    // BAD-1578: command runners the reader took as the command.
    ['taskset -c 0 git push --force origin main', 'force-push'],
    ['arch -arm64 git push --force origin main', 'force-push'],
    ['gtimeout 5 git push --force origin main', 'force-push'],
    ['taskset --frobnicate 0 git push --force origin main', 'unreadable-command'],
    // BAD-1622: g-prefixed GNU tools, namespace runners and package runners.
    ['grm -rf /opt/data', 'delete-outside-workspace'],
    ['unshare -r rm -rf /opt/data', 'delete-outside-workspace'],
    ['npx rimraf /opt/data', 'delete-outside-workspace'],
    ['pnpm exec git push --force origin main', 'force-push'],
    ['chroot /srv/root rm -rf /opt/data', 'unreadable-command'],
    // BAD-1674: the third runner batch, a new deleter and an unknown first word.
    ['fakeroot rm -rf /opt/data', 'delete-outside-workspace'],
    ['pnpx rimraf /opt/data', 'delete-outside-workspace'],
    ['trash /opt/data', 'delete-outside-workspace'],
    ['frobwrap git push --force origin main', 'force-push'],
    ['bwrap --bind /srv/data /work/data rm -rf /work/data', 'unreadable-command'],
    // BAD-1723: a container's host bind mounts.
    ['docker run --rm -v /opt/data:/d alpine rm -rf /d', 'delete-outside-workspace'],
    [
      'podman run --mount type=bind,src=/opt/data,dst=/d alpine rm -rf /d',
      'delete-outside-workspace'
    ],
    ['nerdctl run --volume /opt/data:/d alpine sh -c "rm -rf /d"', 'delete-outside-workspace'],
    // BAD-2178: a substitution that holds another, in quotes.
    ['out="$(git push --force origin $(git branch --show-current))"', 'force-push'],
    // BAD-2179: stopping programs by name.
    ['sudo pkill -f node', 'stop-other-processes'],
    // BAD-2203: the same through ids looked up by name.
    ['pgrep -f node | xargs kill', 'stop-other-processes']
  ])('denies %s as %s', async (command, rule) => {
    const reply = await forceTheHook(`chat-${randomUUID()}`, undefined, command)
    expect(child(reply, 'hookSpecificOutput').permissionDecision).toBe('deny')
    expect(listCommandGuardAudit(1)[0]).toMatchObject({ rule, surface: 'native-chat' })
  })
})

describe('command guard proof: chat worker', () => {
  it('denies and audits a force push from a worker chat in a folder workspace', async () => {
    const session = `worker-${randomUUID()}`
    structuredWorkerIdentities.register({
      handle: mintStructuredWorkerHandle(),
      sessionId: session,
      agent: 'claude',
      paneKey: 'tab-1:leaf-1',
      processIncarnation: 'test',
      worktreeId: 'folder:notes',
      hostScope: { kind: 'local', hostId: 'local' }
    })
    const reply = await forceTheHook(session, 'folder:notes')
    expect(child(reply, 'hookSpecificOutput').permissionDecision).toBe('deny')
    expect(listCommandGuardAudit(1)[0]).toMatchObject({
      surface: 'chat-worker',
      rule: 'force-push',
      workspaceId: 'folder:notes'
    })
    const monitor = await forceTheHook(session, 'folder:notes', {
      tool: 'Monitor',
      input: { command: 'git push --force origin main' }
    })
    expect(child(monitor, 'hookSpecificOutput').permissionDecision).toBe('deny')
    expect(
      forkCommandGuardStatus([]).surfaces?.find((row) => row.surface === 'chat-worker')
    ).toMatchObject({
      guarded: true,
      chats: { guarded: 1, unguarded: 0 }
    })
  })
})
