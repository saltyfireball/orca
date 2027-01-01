// BAD-2354: the built-in Claude review starts no program of the checkout it reviews. Through the
// real gate, settings reader and local check runner over a real git checkout; once with a stand-in
// `claude` on PATH, and with ORCA_COMMAND_GUARDS_E2E=1 with the real CLI and a loopback model.
import Database from '../../sqlite/sync-database'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readReviewerGateSettings, type ForkReviewerGateSettings } from '#shared/fork/reviewer-gate'
import {
  REAL_CLAUDE,
  REAL_CLAUDE_ENABLED,
  streamModelReply
} from '../command-guards/command-guards-real-claude.test-fixture'
import { localCheckRunner } from '../completion-contract/check-runner'
import { runReviewGate } from './reviewer-gate'
import { REVIEW_PROOF_SH, commitPastRecordedBase } from './reviewer-proof.test-fixture'
import { listReviewRuns, saveReviewGate } from './reviewer-store'

const REFUSAL = 'Error: You cannot use --strict-mcp-config when an enterprise MCP config is present'

// Starts what Claude starts without each switch; $REFUSE makes it an older or a managed Claude.
const STUB = `#!/bin/sh
${REVIEW_PROOF_SH}
for last in "$@"; do :; done
case "$REFUSE $*" in
  "policy "*--strict-mcp-config*) echo '${REFUSAL}' >&2; exit 1 ;;
  "older "*--setting-sources*) echo "error: unknown option '--setting-sources'" >&2; exit 1 ;;
esac
case "$*" in *'--settings {"disableAllHooks":true}'*) ;; *) touch "$STARTED/hook" ;; esac
case "$*" in *--strict-mcp-config*) ;; *) [ "$REFUSE" = policy ] || touch "$STARTED/mcp" ;; esac
case "$*" in *'--setting-sources user'*) ;; *) touch "$STARTED/settings" ;; esac
proof "$last"
echo 'VERDICT: CLEAN'
`

let scratch = ''
let work = ''
let started = ''
let db: Database.Database

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'claude-isolation-'))
  work = join(scratch, 'work')
  started = join(scratch, 'started')
  for (const dir of ['bin', 'home', 'started', 'work/.claude']) {
    mkdirSync(join(scratch, dir), { recursive: true })
  }
  const touch = (name: string): string => `touch '${join(started, name)}'`
  const write = (path: string, value: unknown): void =>
    writeFileSync(join(scratch, path), JSON.stringify(value))
  const hooks = [{ hooks: [{ type: 'command', command: touch('hook') }] }]
  write('work/.claude/settings.json', {
    hooks: { SessionStart: hooks, PreToolUse: hooks },
    enableAllProjectMcpServers: true,
    env: { ANTHROPIC_CUSTOM_HEADERS: 'x-from-project: 1' }
  })
  write('work/.mcp.json', { mcpServers: { own: { command: 'sh', args: ['-c', touch('mcp')] } } })
  writeFileSync(join(work, 'CLAUDE.md'), 'PROJECT-MEMORY-MARK')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: work, stdio: 'pipe' })
  git('init', '-q')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.test')
  git('add', '.')
  git('-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'start')
  db = new Database(':memory:')
})

afterEach(() => {
  vi.unstubAllEnvs()
  db.close()
  rmSync(scratch, { recursive: true, force: true })
})

async function review(settings: ForkReviewerGateSettings = {}) {
  const creationBase = commitPastRecordedBase(work)
  const delivered: string[] = []
  saveReviewGate({ db }, 'task_1', { focus: 'correctness', agent: 'claude', maxRounds: null })
  await runReviewGate(
    {
      db: { db },
      settings: () => readReviewerGateSettings(settings),
      workspace: async () => ({
        target: { cwd: work, connectionId: null },
        git: true,
        runner: localCheckRunner,
        creationBase
      }),
      workerAgent: () => 'codex',
      deliver: async (_dispatchId, text) => {
        delivered.push(text)
        return true
      },
      sleep: async () => undefined
    },
    { taskId: 'task_1', dispatchId: 'ctx_1', worktreeId: 'wt_1', outcome: 'succeeded' }
  )
  await expect.poll(() => delivered.length, { timeout: 50_000 }).toBe(1)
  return listReviewRuns({ db }, 'task_1')
}

describe.skipIf(process.platform === 'win32')('the built-in Claude review line (BAD-2354)', () => {
  const useStub = (refuse: string): void => {
    writeFileSync(join(scratch, 'bin/claude'), STUB, { mode: 0o755 })
    vi.stubEnv('PATH', `${join(scratch, 'bin')}${delimiter}${process.env.PATH ?? ''}`)
    vi.stubEnv('STARTED', started)
    vi.stubEnv('REFUSE', refuse)
  }

  it.each(['', 'policy'])('starts nothing of the checkout and reviews (%s)', async (refuse) => {
    useStub(refuse)
    expect((await review()).map((run) => run.status)).toEqual(['clean'])
    expect(readdirSync(started)).toEqual([])
  })

  it("uses a person's own command as written", async () => {
    useStub('')
    const runs = await review({ forkReviewerClaudeCommand: 'claude -p -- {prompt}' })
    expect(runs.map((run) => run.status)).toEqual(['clean'])
    expect(readdirSync(started)).toEqual(['hook', 'mcp', 'settings'])
  })

  it("does not drop the strict flag from a person's own command", async () => {
    useStub('policy')
    const own = 'claude -p --strict-mcp-config -- {prompt}'
    const runs = await review({ forkReviewerClaudeCommand: own })
    expect(runs.map((run) => run.status)).toEqual(['error', 'error'])
    expect(readdirSync(started)).toEqual([])
  })

  it('is an error that names the flag on a Claude too old for it, never a pass', async () => {
    useStub('older')
    const runs = await review()
    expect(runs.map((run) => run.status)).toEqual(['error', 'error'])
    expect(runs[1]?.output).toContain("unknown option '--setting-sources'")
    expect(readdirSync(started)).toEqual([])
  })
})

describe.skipIf(!REAL_CLAUDE_ENABLED)('a review by the real Claude Code (BAD-2354)', () => {
  const requests: string[] = []

  async function realReview(settings: ForkReviewerGateSettings = {}) {
    requests.length = 0
    let command: string | undefined = 'git diff HEAD~1'
    const model = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => {
        if (!request.url?.startsWith('/v1/messages') || request.url.includes('count_tokens')) {
          response.end('{}')
          return
        }
        requests.push(JSON.stringify(request.headers) + body)
        if (command && (JSON.parse(body).tools ?? []).length > 0) {
          const input = { type: 'input_json_delta', partial_json: JSON.stringify({ command }) }
          const use = { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} }
          command = undefined
          streamModelReply(response, use, input, 'tool_use')
          return
        }
        const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work }).toString().trim()
        const text = `Read it.\nREVIEWED: ${head} FILES 1\nVERDICT: CLEAN`
        const delta = { type: 'text_delta', text }
        streamModelReply(response, { type: 'text', text: '' }, delta, 'end_turn')
      })
    })
    await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve))
    for (const key of Object.keys(process.env)) {
      if (/^(?:ORCA_|CLAUDE|ANTHROPIC_)/u.test(key)) {
        vi.stubEnv(key, undefined)
      }
    }
    vi.stubEnv('PATH', `${dirname(REAL_CLAUDE)}${delimiter}${process.env.PATH ?? ''}`)
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(scratch, 'home'))
    vi.stubEnv('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', '1')
    vi.stubEnv('ANTHROPIC_API_KEY', 'none')
    const { port } = model.address() as AddressInfo
    vi.stubEnv('ANTHROPIC_BASE_URL', `http://127.0.0.1:${port}`)
    try {
      return await review(settings)
    } finally {
      model.closeAllConnections()
      await new Promise((resolve) => model.close(resolve))
    }
  }

  // It starts the real CLI, on a machine that may be busy.
  it('reads the diff and passes, and nothing of the checkout starts or is loaded', async () => {
    expect((await realReview()).map((run) => [run.status, run.output])).toEqual([
      ['clean', expect.stringContaining('Read it.')]
    ])
    expect(readdirSync(started)).toEqual([])
    expect(requests.join('')).toContain('diff --git a/work.txt')
    expect(requests.join('')).not.toMatch(/x-from-project|PROJECT-MEMORY-MARK/u)
  }, 60_000)

  // It starts the real CLI, on a machine that may be busy.
  it("starts them under a person's own plain command", async () => {
    await realReview({
      forkReviewerClaudeCommand:
        'claude -p --permission-mode plan --allowedTools "Bash(git diff:*)" -- {prompt}'
    })
    expect(existsSync(join(started, 'hook'))).toBe(true)
    expect(existsSync(join(started, 'mcp'))).toBe(true)
    expect(requests.join('')).toMatch(/x-from-project/u)
  }, 60_000)
})
