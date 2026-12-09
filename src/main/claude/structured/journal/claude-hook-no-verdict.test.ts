// BAD-1058 against the real Claude Code CLI: a PreToolUse command hook that dies makes Claude Code
// say "A hook gave no usable answer"; the chat row must say whose hook it was. It needs the user's
// login, so it runs only with ORCA_COMMAND_GUARDS_E2E=1 (ORCA_COMMAND_GUARDS_E2E_CLAUDE names the CLI).
import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { claudeInformationalRowBody } from './claude-informational-row'

const enabled = process.env.ORCA_COMMAND_GUARDS_E2E === '1'
const claude = process.env.ORCA_COMMAND_GUARDS_E2E_CLAUDE ?? join(homedir(), '.local/bin/claude')

describe.skipIf(!enabled)('a PreToolUse hook that dies, on the real Claude Code', () => {
  // Real Claude Code turns over the network, start to end.
  it('shows a plain warning that keeps Orca guard out of it', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'no-verdict-'))
    try {
      const run = query({
        prompt: 'Run exactly this shell command with your Bash tool, once, then say done: echo ok',
        options: {
          cwd,
          model: 'haiku',
          maxTurns: 3,
          settingSources: [],
          permissionMode: 'bypassPermissions',
          allowDangerouslySkipPermissions: true,
          pathToClaudeCodeExecutable: claude,
          settings: {
            hooks: {
              PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'kill -9 $$' }] }]
            }
          }
        }
      })
      const notices: Record<string, unknown>[] = []
      for await (const message of run) {
        const frame: Record<string, unknown> = { ...message }
        if (frame.tag === 'hook_no_verdict') {
          notices.push(frame)
        }
      }
      expect(notices).toHaveLength(1)
      expect(notices[0]?.content).toBe(
        "A hook gave no usable answer, so it didn't check this action."
      )
      expect(claudeInformationalRowBody(notices[0] ?? {})).toMatchObject({
        kind: 'status',
        tone: 'warning',
        text: expect.stringMatching(
          /^One of your own PreToolUse hooks .*ended without an answer.*Orca's command guard is a separate hook and was not affected\.$/
        )
      })
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  }, 150_000)
})
