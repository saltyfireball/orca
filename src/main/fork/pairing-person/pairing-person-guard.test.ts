// BAD-1374: the pair-device command guard rule, through the terminal hook's answer and the audit list.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listCommandGuardAudit } from '../command-guards/command-guards-audit'
import {
  forkCommandGuardAnswer,
  startForkCommandGuards
} from '../command-guards/command-guards-live'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'guard-pair-'))
  mkdirSync(join(root, '.git'))
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  startForkCommandGuards({
    parts: { host: { requireStore: () => ({ getSettings: () => ({}), getRepos: () => [] }) } }
  })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const ask = (command: string): Promise<string | null> =>
  forkCommandGuardAnswer(
    'claude',
    { payload: { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } } },
    { paneKey: 'tab:1', worktreeId: `repo1::${root}`, hookEventName: 'PreToolUse' },
    true
  )

describe('pair-device guard (BAD-1374)', () => {
  it.each([
    'orca pair',
    'orca pair --grant-desktop-control',
    'orca pair --mobile --relay',
    'cd /tmp && orca pair --address 10.0.0.5 --json',
    'orca devices approve --target ab12cd'
  ])('denies %s from an agent and audits it', async (command) => {
    const before = listCommandGuardAudit(2000).length
    const answer = JSON.parse((await ask(command)) ?? '{}')
    expect(answer.hookSpecificOutput.permissionDecision).toBe('deny')
    expect(answer.hookSpecificOutput.permissionDecisionReason).toMatch(/only a person decides/)
    expect(listCommandGuardAudit(2000)).toHaveLength(before + 1)
    expect(listCommandGuardAudit(1)[0]).toMatchObject({ rule: 'pair-device', command })
  })

  it.each(['orca pair --help', 'orca devices list', 'orca devices deny --target ab12cd'])(
    'lets %s through',
    async (command) => {
      expect(await ask(command)).toBeNull()
    }
  )
})
