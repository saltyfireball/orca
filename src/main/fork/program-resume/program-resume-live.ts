// BAD-1230 (FORK.md "Program Resume (OSC 7577)"): the one Program Resume service of this process and
// its hooks. The spawn hooks give each pane's first process its token and bind it to the PTY; the
// output hook reads reports; the runtime settle hook attaches settings, panes and the PTY writer;
// the desktop app's restart guard sets the confirm (a server has none, so nothing is offered there).
// Keep electron out of this file: orcad loads it.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { layoutContainsLeafId } from '../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { isClosedPaneFenced } from '../../persistence/terminal-topology/pane-ownership/closed-pane-binding-fence'
import { isForkPauseAllEngaged } from '../pause-all/pause-all-state'
import { PROGRAM_RESUME_FILE_NAME } from './program-resume-file'
import { OSC7577_TOKEN_ENV } from './osc7577-token-env'
import {
  ProgramResumeService,
  type ProgramResumeOffer,
  type SpawnCommitted
} from './program-resume-service'

const PROMPT_WAIT_MS = 5000

// A token from the terminal this app was started in is never passed on (the protocol's rule): gone
// at load, before any pane or ssh process starts.
delete process.env[OSC7577_TOKEN_ENV]

let service: ProgramResumeService | null = null
let confirm: ((offer: ProgramResumeOffer) => Promise<boolean>) | null = null

function live(): ProgramResumeService {
  if (!service) {
    service = new ProgramResumeService({
      path: hasAppEnvironment()
        ? join(getAppEnvironment().getPath('userData'), PROGRAM_RESUME_FILE_NAME)
        : null,
      nowMs: Date.now,
      runId: randomUUID(),
      platform: process.platform,
      elevated: process.getuid?.() === 0,
      promptWaitMs: PROMPT_WAIT_MS
    })
  }
  return service
}

/** Spawn env hook: a pane's first process gets a fresh token; a spawn naming no pane gets none. */
export function stampForkProgramResumeToken(env: Record<string, string>, paneKey: string | null) {
  if (paneKey) {
    env[OSC7577_TOKEN_ENV] = live().mintToken(paneKey)
  } else {
    delete env[OSC7577_TOKEN_ENV]
  }
}

/** Spawn commit hook: binds the token to the PTY, and offers a lost program's command once. */
export function forkProgramResumeSpawnCommitted(spawn: SpawnCommitted): void {
  void live()
    .spawnCommitted(spawn)
    .catch((error: unknown) =>
      console.warn('[fork-program-resume] spawn bookkeeping failed', error)
    )
}

/** PTY output hook. */
export function forkProgramResumeIngest(ptyId: string, data: string): void {
  live().ingest(ptyId, data)
}

/** Desktop only: how a person is asked. */
export function setForkProgramResumeConfirm(ask: (offer: ProgramResumeOffer) => Promise<boolean>) {
  confirm = ask
}

type ProgramResumeStore = {
  getSettings: () => { nativeChatResumeWorkOnRestart?: boolean }
  getWorkspaceSessionHostIds?: () => readonly ExecutionHostId[]
  getWorkspaceSession?: (hostId: ExecutionHostId) => WorkspaceSessionState | null | undefined
}

export type ForkProgramResumeRuntime = {
  requireStore: () => ProgramResumeStore
  writeTerminalPreviewInput: (ptyId: string, data: string) => Promise<boolean>
}

function anySession(
  store: ProgramResumeStore,
  test: (session: WorkspaceSessionState) => boolean
): boolean {
  return (store.getWorkspaceSessionHostIds?.() ?? []).some((hostId) => {
    const session = store.getWorkspaceSession?.(hostId)
    return session ? test(session) : false
  })
}

function paneInLayouts(store: ProgramResumeStore, paneKey: string): boolean {
  const pane = parsePaneKey(paneKey)
  if (!pane || isClosedPaneFenced(paneKey)) {
    return false
  }
  return anySession(store, (session) =>
    layoutContainsLeafId(session.terminalLayoutsByTabId?.[pane.tabId]?.root ?? null, pane.leafId)
  )
}

/** A saved catalog agent session for the pane: Orca's own resume owns it. */
function paneHasOwnResume(store: ProgramResumeStore, paneKey: string): boolean {
  return anySession(store, (session) => Boolean(session.sleepingAgentSessionsByPaneKey?.[paneKey]))
}

/** Runtime settle hook (desktop, `orca serve` and orcad). */
export function startForkProgramResume(runtime: ForkProgramResumeRuntime): void {
  const store = runtime.requireStore()
  live().attachHost({
    resumeWorkOnRestart: () => store.getSettings().nativeChatResumeWorkOnRestart === true,
    paused: () => isForkPauseAllEngaged(),
    paneExists: (paneKey) => paneInLayouts(store, paneKey),
    hasOwnResume: (paneKey) => paneHasOwnResume(store, paneKey),
    confirm: confirm ? (offer) => confirm!(offer) : null,
    write: (ptyId, data) => runtime.writeTerminalPreviewInput(ptyId, data)
  })
}
