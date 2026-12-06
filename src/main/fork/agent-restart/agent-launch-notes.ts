// BAD-1508 (FORK.md "Restart a chat's agent"): what each custom agent chat's process was started
// with, noted at its spawn or reattach, so the chat can tell when it runs old code. A kept agent
// outlives the app under the terminal daemon, so the saved definition it started with is kept on
// disk (a hash only, never env values) beside its pid and start time, and a reattach reads it back.
import { createHash, randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  CUSTOM_ACP_AGENT,
  type ForkCustomAcpAgent
} from '../../../shared/fork/custom-acp-agents/custom-acp-agent-types'
import { PROCESS_START_TIME_TOLERANCE_MS } from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { forkCustomAcpAgentEnvValues } from '../custom-acp-agents/custom-acp-agent-env-store'
import {
  forkCustomAcpAgentNamed,
  forkCustomAcpAgentNameOfHome
} from '../custom-acp-agents/custom-acp-agents-host'
import type { AgentProgramLaunch } from './agent-program-files'

export const AGENT_LAUNCH_NOTES_FILE_NAME = 'fork-agent-launches.json'
const MAX_NOTES = 200

export type ForkAgentLaunchNote = {
  agentName: string
  pid: number
  /** When the process started (ms); program files changed after it are newer than its code. */
  startedAt: number
  /** Hash of the saved definition it started with; null when an older build started it. */
  definitionKey: string | null
  launch: AgentProgramLaunch
}

type SavedNote = { pid: number; startedAt: number; definitionKey: string }

const notes = new Map<string, ForkAgentLaunchNote>()
let saved: Promise<Map<string, SavedNote>> | null = null
let writes: Promise<void> = Promise.resolve()

function notesPath(): string | null {
  return hasAppEnvironment()
    ? join(getAppEnvironment().getPath('userData'), AGENT_LAUNCH_NOTES_FILE_NAME)
    : null
}

/** The saved agent as a start reads it: command, arguments, folder and env values, hashed. */
export function customAgentDefinitionKey(agent: ForkCustomAcpAgent): string {
  const values = forkCustomAcpAgentEnvValues(agent.name)
  const env = (agent.env ?? []).map((name) => [name, values[name] ?? null])
  return createHash('sha256')
    .update(JSON.stringify([agent.command, agent.args ?? [], agent.cwd ?? null, env]))
    .digest('hex')
}

function readSaved(): Promise<Map<string, SavedNote>> {
  saved ??= (async () => {
    const path = notesPath()
    const map = new Map<string, SavedNote>()
    if (!path) {
      return map
    }
    try {
      const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
      const launches = (parsed as { launches?: unknown } | null)?.launches
      for (const [id, value] of Object.entries(
        launches && typeof launches === 'object' ? launches : {}
      )) {
        const note = value as Partial<SavedNote> | null
        if (
          typeof note?.pid === 'number' &&
          typeof note.startedAt === 'number' &&
          typeof note.definitionKey === 'string'
        ) {
          map.set(id, {
            pid: note.pid,
            startedAt: note.startedAt,
            definitionKey: note.definitionKey
          })
        }
      }
    } catch {
      // No file yet, or a damaged one: a reattached agent then reads as started by an older build.
    }
    return map
  })()
  return saved
}

function writeSaved(map: Map<string, SavedNote>): Promise<void> {
  const path = notesPath()
  if (!path) {
    return Promise.resolve()
  }
  const entries = [...map].slice(-MAX_NOTES)
  writes = writes.then(async () => {
    try {
      if (entries.length === 0) {
        await rm(path, { force: true })
        return
      }
      const temp = `${path}.${randomUUID()}.tmp`
      await writeFile(temp, JSON.stringify({ version: 1, launches: Object.fromEntries(entries) }), {
        mode: 0o600
      })
      await rename(temp, path)
    } catch (error) {
      console.warn('[fork-agent-restart] saving agent launch notes failed', error)
    }
  })
  return writes
}

/** Notes a chat's agent process once it spawned or was reattached. Only custom agents are noted. */
export async function noteForkAgentLaunch(input: {
  sessionId: string
  agent: string
  accountHome: AgentSessionAccountHome | undefined
  command: string
  args: readonly string[]
  cwd: string
  env: Readonly<Record<string, string>>
  pid: number
  /** The process's own start time; 0 or null when it could not be read. */
  processStartTimeMs: number | null
  reattached: boolean
}): Promise<void> {
  const agentName =
    input.agent === CUSTOM_ACP_AGENT
      ? forkCustomAcpAgentNameOfHome(input.accountHome ?? null)
      : null
  const agent = agentName ? forkCustomAcpAgentNamed(agentName) : null
  if (!agentName || !agent) {
    notes.delete(input.sessionId)
    return
  }
  const startedAt = input.processStartTimeMs || Date.now()
  const map = await readSaved()
  const before = map.get(input.sessionId)
  const sameProcess =
    before !== undefined &&
    before.pid === input.pid &&
    Math.abs(before.startedAt - startedAt) <= PROCESS_START_TIME_TOLERANCE_MS
  const definitionKey = !input.reattached
    ? customAgentDefinitionKey(agent)
    : sameProcess
      ? before.definitionKey
      : null
  notes.set(input.sessionId, {
    agentName,
    pid: input.pid,
    startedAt,
    definitionKey,
    launch: {
      command: input.command,
      args: [...input.args],
      cwd: agent.cwd ?? input.cwd,
      env: { PATH: input.env.PATH ?? input.env.Path, PYTHONPATH: input.env.PYTHONPATH }
    }
  })
  if (definitionKey !== null && !sameProcess) {
    map.delete(input.sessionId)
    map.set(input.sessionId, { pid: input.pid, startedAt, definitionKey })
    await writeSaved(map)
  }
}

export function forkAgentLaunchNote(sessionId: string): ForkAgentLaunchNote | null {
  return notes.get(sessionId) ?? null
}

/** Test seam. */
export async function resetForkAgentLaunchNotesForTests(): Promise<void> {
  await writes
  notes.clear()
  saved = null
}
