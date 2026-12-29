// BAD-1230 (FORK.md "Program Resume (OSC 7577)"): the one Program Resume service of this process and
// its hooks. The spawn hooks give each pane's first process its token and bind it to the PTY; the
// output hook reads reports; the runtime settle hook attaches settings, panes and the PTY writer;
// the desktop app's restart guard sets the confirm (`orca serve` and orcad have none, so nothing is
// offered there, and the skip is a trace row).
// Keep electron out of this file: orcad loads it.
import { randomUUID } from 'node:crypto'
import { basename, isAbsolute, join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import { isRemoteExecutionHostPtyId } from '../../../shared/execution-host/remote-execution-host-pty-id'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { layoutContainsLeafId } from '../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import {
  FOLDER_WORKSPACE_INSTANCE_SEPARATOR,
  splitWorktreeId,
  splitWorktreeIdForFilesystem
} from '../../../shared/worktree/id'
import { hasUnsafeShellCharacters } from '../../../shared/fork/shell-fence'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { isClosedPaneFenced } from '../../persistence/terminal-topology/pane-ownership/closed-pane-binding-fence'
import { isForkPauseAllEngaged, onForkPauseAllChanged } from '../pause-all/pause-all-state'
import { programResumeContent } from './program-resume-content'
import { PROGRAM_RESUME_FILE_NAME } from './program-resume-file'
import { OSC7577_TOKEN_ENV } from './osc7577-token-env'
import { ProgramResumeService } from './program-resume-service'
import type { ProgramResumeOffer, SpawnCommitted } from './program-resume-types'

const PROMPT_WAIT_MS = 5000
const PANE_LABEL_MAX = 120
export const PROGRAM_RESUME_SKIP_TRACE = 'program_resume_skip'

let workspaceRoots: () => readonly string[] = () => []

/** The login shell's PATH first, as the pane's shell has it; the probe is run once per app start. */
async function shellSearchPath(): Promise<string> {
  const { hydrateShellPath } = await import('../../shell-environment/hydrate-shell-path')
  const { segments } = await hydrateShellPath()
  return [...segments, process.env.PATH ?? ''].filter(Boolean).join(':')
}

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
      promptWaitMs: PROMPT_WAIT_MS,
      // A remote pane's file is on its own host: it cannot be read here, so its yes is not kept.
      content: async (executable, cwd, ptyId) =>
        isRemoteExecutionHostPtyId(ptyId)
          ? null
          : programResumeContent(executable, cwd, { searchPath: shellSearchPath, workspaceRoots })
    })
  }
  return service
}

/**
 * Spawn env hook: a pane's first process gets a fresh token; a spawn naming no pane gets none, and
 * (BAD-2057) neither does a pane Orca starts a catalog agent in: the agent keeps Orca's own resume,
 * so the token would only let the commands it runs, sandboxed or not, sign a report for the pane.
 */
export function stampForkProgramResumeToken(
  env: Record<string, string>,
  paneKey: string | null,
  launchAgent?: unknown
) {
  if (paneKey && !isTuiAgent(launchAgent)) {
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

/** spawn-operation.ts's one-line hook (it sits at its line budget): the committed spawn's facts. */
export function forkProgramResumeSpawnOutcome(
  args: { command?: string; launchAgent?: unknown },
  facts: { savedResumePaneKey?: string | null; paneKey?: string | null; launchConfig?: unknown },
  isReattach: boolean | undefined,
  ptyId: string
): void {
  forkProgramResumeSpawnCommitted({
    paneKey: facts.savedResumePaneKey ?? facts.paneKey ?? null,
    ptyId,
    isReattach: isReattach === true,
    launches: Boolean(args.command?.trim() || args.launchAgent || facts.launchConfig)
  })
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
  getRepos?: () => readonly { path: string }[]
  getAllWorktreeMeta?: () => Record<string, unknown>
  getFolderWorkspaces?: () => readonly { folderPath: string }[]
  getWorktreeMeta?: (worktreeId: string) => { displayName?: string } | undefined
}

export type ForkProgramResumeRuntime = {
  parts: {
    input: { writeTerminalPreviewInput: (ptyId: string, data: string) => Promise<boolean> }

    host: {
      requireStore: () => ProgramResumeStore
    }
  }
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

function workspaceName(store: ProgramResumeStore, worktreeId: string): string {
  const named = store.getWorktreeMeta?.(worktreeId)?.displayName
  if (named) {
    return named
  }
  const path = splitWorktreeId(worktreeId)?.worktreePath ?? worktreeId
  return basename(path.split(FOLDER_WORKSPACE_INSTANCE_SEPARATOR)[0]) || worktreeId
}

/** Every workspace folder this app knows: projects, their worktrees and folder workspaces. */
function workspaceFolders(store: ProgramResumeStore): string[] {
  const worktreeIds = [
    ...Object.keys(store.getAllWorktreeMeta?.() ?? {}),
    ...(store.getWorkspaceSessionHostIds?.() ?? []).flatMap((hostId) =>
      Object.keys(store.getWorkspaceSession?.(hostId)?.tabsByWorktree ?? {})
    )
  ]
  const folders = [
    ...(store.getRepos?.() ?? []).map((repo) => repo.path),
    ...(store.getFolderWorkspaces?.() ?? []).map((workspace) => workspace.folderPath),
    ...worktreeIds.flatMap((id) => splitWorktreeIdForFilesystem(id)?.worktreePath ?? [])
  ]
  return [...new Set(folders.filter(isAbsolute))]
}

function paneTab(store: ProgramResumeStore, tabId: string) {
  for (const hostId of store.getWorkspaceSessionHostIds?.() ?? []) {
    const tabsByWorktree = store.getWorkspaceSession?.(hostId)?.tabsByWorktree ?? {}
    for (const tabs of Object.values(tabsByWorktree)) {
      const tab = tabs.find((candidate) => candidate.id === tabId)
      if (tab) {
        return tab
      }
    }
  }
  return null
}

/** "Workspace - tab" for the confirm; null when the pane is not found or the text is unreadable
 *  (a tab title can come from pane output). */
function describePane(store: ProgramResumeStore, paneKey: string): string | null {
  const pane = parsePaneKey(paneKey)
  const tab = pane ? paneTab(store, pane.tabId) : null
  if (!tab) {
    return null
  }
  const title = tab.customTitle || tab.title
  const workspace = workspaceName(store, tab.worktreeId)
  const label = title ? `${workspace} - ${title}` : workspace
  if (hasUnsafeShellCharacters(label)) {
    return null
  }
  return label.length > PANE_LABEL_MAX ? `${label.slice(0, PANE_LABEL_MAX - 3)}...` : label
}

/** Runtime settle hook (desktop, `orca serve` and orcad). */
export function startForkProgramResume(runtime: ForkProgramResumeRuntime): void {
  const store = runtime.parts.host.requireStore()
  workspaceRoots = () => workspaceFolders(store)
  live().attachHost({
    resumeWorkOnRestart: () => store.getSettings().nativeChatResumeWorkOnRestart === true,
    paused: () => isForkPauseAllEngaged(),
    paneExists: (paneKey) => paneInLayouts(store, paneKey),
    hasOwnResume: (paneKey) => paneHasOwnResume(store, paneKey),
    confirm: confirm ? (offer) => confirm!(offer) : null,
    write: (ptyId, data) => runtime.parts.input.writeTerminalPreviewInput(ptyId, data),
    onPauseAllReleased: (listener) =>
      onForkPauseAllChanged((state) => {
        if (!state.engaged) {
          listener()
        }
      }),
    describePane: (paneKey) => describePane(store, paneKey),
    onSkip: (skip) => recordDurableCrashBreadcrumb(PROGRAM_RESUME_SKIP_TRACE, { skip })
  })
}
