// BAD-2057 (FORK.md "Program Resume (OSC 7577)"): a pane Orca starts a catalog agent in gets no
// OSC 7577 token, so nothing the agent runs, sandboxed or not, can sign a resume report for the pane;
// a plain shell pane keeps its token and its program can still register a resume. The spawn env is
// built by the desktop's real pty spawn env step (assemblePtyIpcSpawnEnv), which calls the same pane
// env hook as the runtime spawn; the report goes through the live Program Resume service. Only the
// Codex host env step that follows the hook is a stand-in.
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { PtySpawnIpcArgs, PtySpawnIpcDeps } from '../../ipc/pty/spawn/spawn-types'

vi.mock('../../ipc/pty/ipc/spawn-env-codex', () => ({
  assemblePtyIpcSpawnCodexEnv: async () => {}
}))

const TAB = 'tab-3'
const LEAF = '6d1e2f3a-4b5c-4d6e-8f70-81a2b3c4d5e6'
const PANE = `${TAB}:${LEAF}`

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'osc7577-agent-pane-'))
  setAppEnvironment({
    getPath: () => dir,
    getAppPath: () => dir,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  vi.resetModules()
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** One pane spawn through the IPC env step; returns the env its process gets. */
async function spawnPaneEnv(launchAgent?: string): Promise<Record<string, string>> {
  const { createPtyIpcSpawnState } = await import('../../ipc/pty/ipc/spawn-state')
  const { assemblePtyIpcSpawnEnv } = await import('../../ipc/pty/ipc/spawn-env')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the env step reads only these members.
  const args = {
    worktreeId: 'repo-1::/work/demo',
    tabId: TAB,
    leafId: LEAF,
    cols: 80,
    rows: 24,
    env: { ORCA_PANE_KEY: PANE, PATH: '/usr/bin' },
    ...(launchAgent ? { launchAgent, command: launchAgent } : {})
  } as unknown as PtySpawnIpcArgs
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no runtime, as a plain window spawn.
  const deps = {
    store: {},
    getLocalPtyStartupPromise: () => undefined
  } as unknown as PtySpawnIpcDeps
  const ctx = createPtyIpcSpawnState(deps, args)
  await assemblePtyIpcSpawnEnv(ctx)
  expect(ctx.baseEnv?.ORCA_PANE_KEY).toBe(PANE)
  return ctx.baseEnv ?? {}
}

/** A program in the pane announces its resume command, signed with the token it was given. */
function announce(token: string): string {
  const argv = ['pi', '--session', 'demo-session']
  const body = `pid=4242:time=${Math.floor(Date.now() / 1000)}:argv=${argv
    .map((arg) => Buffer.from(arg).toString('base64'))
    .join(',')}`
  const mac = createHash('sha256').update(`${body}:${token}`).digest('hex')
  return `\x1b]7577;${body}:mac=${mac}\x1b\\`
}

async function savedRecord() {
  const text = await readFile(join(dir, 'fork-program-resume.json'), 'utf8').catch(() => '{}')
  return JSON.parse(text).records?.[PANE]
}

describe('the OSC 7577 token of a pane', () => {
  it('reaches a plain shell pane, whose program registers a resume', async () => {
    const env = await spawnPaneEnv()
    const token = env.OSC7577_TOKEN
    expect(token).toMatch(/^[A-Za-z0-9_-]{22,64}$/)
    const live = await import('./program-resume-live')
    live.forkProgramResumeSpawnCommitted({
      paneKey: PANE,
      ptyId: 'pty-shell',
      isReattach: false,
      launches: false
    })
    await vi.waitFor(async () => {
      live.forkProgramResumeIngest('pty-shell', announce(token))
      expect((await savedRecord())?.argv).toEqual(['pi', '--session', 'demo-session'])
    })
  })

  it.each(['claude', 'codex'])(
    'is not given to a pane Orca starts %s in, so its commands cannot register one',
    async (agent) => {
      const env = await spawnPaneEnv(agent)
      expect(env).not.toHaveProperty('OSC7577_TOKEN')
      const live = await import('./program-resume-live')
      live.forkProgramResumeSpawnCommitted({
        paneKey: PANE,
        ptyId: 'pty-agent',
        isReattach: false,
        launches: true
      })
      // A command the agent runs signs with what it has: no token, or one it guessed.
      live.forkProgramResumeIngest('pty-agent', announce(''))
      live.forkProgramResumeIngest('pty-agent', announce('A'.repeat(32)))
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(await savedRecord()).toBeUndefined()
    }
  )
})
