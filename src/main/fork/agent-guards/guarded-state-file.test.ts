// BAD-1476: a guards file that was there and is now missing, damaged or changed is never read as
// empty. Real files in a temporary data folder, through the same constructors the service uses.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  AGENT_GUARDS_FILE,
  AGENT_GUARDS_LATCH_FILE,
  AUTOMATION_CAPS_FILE
} from '../../../shared/fork/agent-guards-files'
import {
  agentGuardsFile,
  parseAgentGuardRecords,
  serializeAgentGuardRecords,
  type AgentGuardRecords
} from './agent-guards-state'
import { automationCapsFile, serializeAutomationCapOverrides } from './automation-caps-state'
import type { GuardedStateNotice } from './guarded-state-file'

let dir: string
let notices: GuardedStateNotice[]
const notice = (next: GuardedStateNotice): void => {
  notices.push(next)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'guard-file-'))
  notices = []
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const pausedRecords = (): AgentGuardRecords =>
  new Map([
    [
      'chat-a',
      {
        kind: 'chat',
        agent: 'claude',
        title: 'Loop test',
        worktreeId: null,
        paused: { reason: 'loop', at: 1000, repeats: 6 },
        baselineUsd: 4.5,
        at: 1000
      }
    ]
  ])

/** A first run that paused a chat and saved it. */
async function savedPause(): Promise<void> {
  const file = agentGuardsFile(dir, notice)
  const records = await file.load(serializeAgentGuardRecords)
  expect(records.size).toBe(0)
  await file.write(serializeAgentGuardRecords(pausedRecords()))
}

async function restart(): Promise<AgentGuardRecords> {
  return agentGuardsFile(dir, notice).load(serializeAgentGuardRecords)
}

describe('the agent guards file', () => {
  it('starts empty, with no notice, when neither file was ever written', async () => {
    expect((await restart()).size).toBe(0)
    expect(notices).toEqual([])
  })

  it('keeps a pause and the spend set aside when the file is gone at the next start', async () => {
    await savedPause()
    rmSync(join(dir, AGENT_GUARDS_FILE))
    const records = await restart()
    expect(records.get('chat-a')?.paused?.reason).toBe('loop')
    expect(records.get('chat-a')?.baselineUsd).toBe(4.5)
    expect(notices).toMatchObject([{ unrecoverable: false }])
    expect(notices[0].text).toContain(AGENT_GUARDS_FILE)
    // Written back, so the next start is clean.
    expect(
      parseAgentGuardRecords(readFileSync(join(dir, AGENT_GUARDS_FILE), 'utf8')).get('chat-a')
        ?.paused
    ).toBeDefined()
  })

  it('keeps a pause when the file cannot be read', async () => {
    await savedPause()
    writeFileSync(join(dir, AGENT_GUARDS_FILE), '{not json')
    expect((await restart()).get('chat-a')?.paused).toBeDefined()
    expect(notices).toHaveLength(1)
  })

  it('keeps a pause when the file is overwritten with no agents', async () => {
    await savedPause()
    writeFileSync(join(dir, AGENT_GUARDS_FILE), '{"version":1,"agents":{}}\n')
    expect((await restart()).get('chat-a')?.paused).toBeDefined()
    expect(notices).toHaveLength(1)
  })

  it('keeps a pause the file holds when only the latch was emptied', async () => {
    await savedPause()
    writeFileSync(join(dir, AGENT_GUARDS_LATCH_FILE), '{"version":1,"agents":{}}\n')
    expect((await restart()).get('chat-a')?.paused).toBeDefined()
  })

  it('engages the caller with no copy left, and keeps the damaged file aside', async () => {
    await savedPause()
    writeFileSync(join(dir, AGENT_GUARDS_FILE), '{not json')
    rmSync(join(dir, AGENT_GUARDS_LATCH_FILE))
    expect((await restart()).size).toBe(0)
    expect(notices).toMatchObject([{ unrecoverable: true }])
    expect(readdirSync(dir).some((name) => name.startsWith(`${AGENT_GUARDS_FILE}.damaged-`))).toBe(
      true
    )
  })

  it('takes a file from a build before the latch as it is', async () => {
    writeFileSync(join(dir, AGENT_GUARDS_FILE), serializeAgentGuardRecords(pausedRecords()))
    expect((await restart()).get('chat-a')?.paused).toBeDefined()
    expect(notices).toEqual([])
    expect(existsSync(join(dir, AGENT_GUARDS_LATCH_FILE))).toBe(true)
  })

  it('writes the file back while running when it is removed', async () => {
    const file = agentGuardsFile(dir, notice)
    await file.load(serializeAgentGuardRecords)
    await file.write(serializeAgentGuardRecords(pausedRecords()))
    await file.check()
    expect(notices).toEqual([])
    rmSync(join(dir, AGENT_GUARDS_FILE))
    await file.check()
    expect(notices).toHaveLength(1)
    expect(readFileSync(join(dir, AGENT_GUARDS_FILE), 'utf8')).toBe(
      serializeAgentGuardRecords(pausedRecords())
    )
  })
})

describe('the automation caps file', () => {
  it('keeps an automation cap when the file is gone at the next start', async () => {
    const file = automationCapsFile(dir, notice)
    await file.load(serializeAutomationCapOverrides)
    await file.write(serializeAutomationCapOverrides(new Map([['auto-1', { dayUsd: 3 }]])))
    rmSync(join(dir, AUTOMATION_CAPS_FILE))
    const caps = await automationCapsFile(dir, notice).load(serializeAutomationCapOverrides)
    expect(caps.get('auto-1')).toEqual({ dayUsd: 3 })
    expect(notices).toHaveLength(1)
  })
})
