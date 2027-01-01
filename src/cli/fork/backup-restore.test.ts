// BAD-2358 (FORK.md "Backup of Orca's own state"): who may run a restore, and when it may start. What it
// catches: an agent that replaces the owner's chats, and a restore under a running Orca.
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { PAIRING_AGENT_ENV_MARKERS } from '#shared/fork/pairing-person'
import { setForkCallerProcessRead } from '../../main/fork/pairing-person/caller-process-tree'
import type { RuntimeClient } from '../runtime/client'
import { backupRestoreHandler, restoreBackup } from './backup-restore'

const client = (reachable: boolean): RuntimeClient =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a restore asks the client only this.
  ({
    getOfflineRuntimeAdmission: async () => ({ reachable, legacyPidRunning: false, pid: null })
  }) as unknown as RuntimeClient

const run = (): Promise<void> =>
  backupRestoreHandler({
    client: client(false),
    flags: new Map([['file', '/nowhere/a.orcabackup']]),
    cwd: '/',
    json: false
  })

afterEach(() => {
  vi.unstubAllEnvs()
  setForkCallerProcessRead(null)
})

it("refuses an agent's shell, also one that cleared its own variables", async () => {
  vi.stubEnv('CLAUDECODE', '1')
  await expect(run()).rejects.toThrow('restoring a backup needs a person')
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, '')
  }
  setForkCallerProcessRead(async (pid) =>
    pid === process.ppid
      ? { ppid: 4000, command: 'bash', terminal: true }
      : { ppid: 1, command: 'claude', terminal: true }
  )
  await expect(run()).rejects.toThrow('the orca CLI runs under claude')
})

it('refuses while Orca runs, before it asks for the key', async () => {
  const data = mkdtempSync(join(tmpdir(), 'orca-backup-cli-'))
  const asked = vi.fn(async () => '')
  await expect(
    restoreBackup(
      { file: join(data, 'a.orcabackup'), userDataPath: data },
      client(true),
      { askKey: asked, confirm: async () => true },
      () => undefined
    )
  ).rejects.toThrow('Orca is running')
  expect(asked).not.toHaveBeenCalled()
  expect(readdirSync(data)).toEqual([])
  rmSync(data, { recursive: true })
})
