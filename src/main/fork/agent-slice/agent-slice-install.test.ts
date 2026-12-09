// BAD-684: the one `agent-slice` log line, and the daemon hook that calls it.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { TerminalScopeResolution } from '../../daemon/process-scopes/terminal-scopes'
import {
  AGENT_SLICE_NOT_COVERED,
  agentSliceManagerEnv,
  forkApplyAgentSlice
} from './agent-slice-install'

const off: TerminalScopeResolution = {
  ceiling: { state: 'off', reason: 'disabled' },
  scopes: { off: 'no_user_manager' }
}

describe('forkApplyAgentSlice', () => {
  it('says once, with the reason, that the slice is off, and what it never holds', async () => {
    const log = vi.fn()
    await forkApplyAgentSlice(off, log, { ORCA_AGENT_SLICE: '1' }, 'linux')
    expect(log).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledWith('agent-slice', {
      applied: [],
      reason: 'terminal scopes off: no_user_manager',
      notCovered: AGENT_SLICE_NOT_COVERED
    })
  })

  it('logs nothing and touches nothing when the switch is off or the host is not Linux', async () => {
    const log = vi.fn()
    await forkApplyAgentSlice(off, log, {}, 'linux')
    await forkApplyAgentSlice(off, log, { ORCA_AGENT_SLICE: '1' }, 'darwin')
    await forkApplyAgentSlice(off, log, { ORCA_AGENT_SLICE: '1' }, 'win32')
    expect(log).not.toHaveBeenCalled()
  })
})

describe.skipIf(process.platform === 'win32')('agentSliceManagerEnv', () => {
  it('points systemctl at the runtime folder that holds the user bus socket, as upstream does', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-slice-bus-'))
    const canonical = join(root, 'canonical')
    const scratch = join(root, 'scratch')
    mkdirSync(canonical)
    mkdirSync(join(scratch, 'bus'), { recursive: true })
    const env = { XDG_RUNTIME_DIR: scratch, DBUS_SESSION_BUS_ADDRESS: 'disabled:' }
    try {
      // Neither holds a socket (a folder named bus is not one): the env stays, minus the no-bus mark.
      expect(await agentSliceManagerEnv(env, canonical)).toEqual({ XDG_RUNTIME_DIR: scratch })
      const bus = createServer()
      await new Promise<void>((resolve) => bus.listen(join(canonical, 'bus'), resolve))
      try {
        expect(await agentSliceManagerEnv(env, canonical)).toEqual({ XDG_RUNTIME_DIR: canonical })
      } finally {
        await new Promise<void>((resolve) => bus.close(() => resolve()))
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
