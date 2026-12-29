// Pause all over a goal the agent's own CLI runs (BAD-2215, FORK.md "Pause all"). Codex, Muse and
// ZCode open a goal's next turn by themselves, so no Orca start passes a gate. While the switch is
// engaged Orca pauses such a goal through the chat's own goal control: at the engage for the chats
// that run one, and later at the first turn or goal row that shows one active. The running turn
// finishes. Resume-all sets only the goals held here active again, once each, also after a restart
// (`fork-pause-all-goal-holds.json`, mode 0600).
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import {
  agentSessionHostStatusBody,
  type AgentSessionHostStatusPresentation
} from '#shared/agent-session/view/agent-session-host-status-rows'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { JournalWriterCommit } from '../../native-chat/agent-session-journal/writing/journal-writer-changes'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { refuseThreadGoalUnsupported } from '../../native-chat/agent-session-wire/operations/structured-agent-session-thread-goal'
import { writeStructuredAgentSessionOrcaNote } from '../../native-chat/agent-session-wire/structured-agent-session-orca-note'
import {
  installForkPauseAllState,
  isForkPauseAllEngaged,
  onForkPauseAllChanged
} from './pause-all-state'

export const PAUSE_ALL_GOAL_HOLDS_FILE_NAME = 'fork-pause-all-goal-holds.json'
const CALLER = { callerKey: 'trusted-local:fork-pause-all-goal' }
const MAX_HELD = 500

const HeldFile = lazyZodSchema(() =>
  z.object({ version: z.literal(1), held: z.array(z.string().min(1).max(200)).max(MAX_HELD) })
)

const held = new Set<string>()
/** One goal change at a time per chat, so a quick release follows the pause it undoes. */
const lanes = new Map<string, Promise<void>>()
let loading: Promise<void> | null = null
let saving: Promise<void> = Promise.resolve()
let unwatch: (() => void) | null = null

const notePath = (): string | null =>
  hasAppEnvironment()
    ? join(getAppEnvironment().getPath('userData'), PAUSE_ALL_GOAL_HOLDS_FILE_NAME)
    : null

function load(): Promise<void> {
  loading ??= (async () => {
    const path = notePath()
    try {
      const parsed = path ? HeldFile.safeParse(JSON.parse(await readFile(path, 'utf8'))) : null
      parsed?.data?.held.forEach((id) => held.add(id))
    } catch {
      // No note, or a damaged one: it releases nothing, and those goals stay paused.
    }
  })()
  return loading
}

function save(): Promise<void> {
  saving = saving
    .then(async () => {
      const path = notePath()
      if (!path) {
        return
      }
      if (held.size === 0) {
        await rm(path, { force: true })
        return
      }
      const temp = `${path}.${randomUUID()}.tmp`
      const note = { version: 1, held: [...held].slice(-MAX_HELD) }
      await writeFile(temp, JSON.stringify(note), { mode: 0o600 })
      await rename(temp, path)
    })
    .catch((error: unknown) => {
      console.warn('[fork-pause-all] saving the held goals failed', error)
    })
  return saving
}

function inLane(sessionId: string, run: (host: StructuredAgentSessionHost) => Promise<void>): void {
  const lane = (lanes.get(sessionId) ?? load())
    .then(async () => {
      const host = getStructuredAgentSessionHost()
      await (host && run(host))
    })
    .catch((error: unknown) => {
      console.warn('[fork-pause-all] holding or resuming a goal failed', { sessionId, error })
    })
    .finally(() => {
      if (lanes.get(sessionId) === lane) {
        lanes.delete(sessionId)
      }
    })
  lanes.set(sessionId, lane)
}

async function setGoal(
  host: StructuredAgentSessionHost,
  sessionId: string,
  status: 'active' | 'paused'
): Promise<boolean> {
  const change = { kind: 'status', status } as const
  const result = await host.mutations.changeThreadGoal(CALLER, {
    envelope: {
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(() => randomUUID(), Date.now()),
      expectedRuntimeFence: host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? null,
      payloadFingerprint: structuredAgentSessionPayloadFingerprint({
        method: 'agentSession.threadGoal',
        sessionId,
        fields: { change }
      })
    },
    change
  })
  if (!result.ok) {
    console.warn('[fork-pause-all] the agent did not take a goal change', {
      sessionId,
      status,
      refusal: result.refusal
    })
  }
  return result.ok
}

const say = (
  host: StructuredAgentSessionHost,
  sessionId: string,
  presentation: AgentSessionHostStatusPresentation
): Promise<void> =>
  writeStructuredAgentSessionOrcaNote(host, sessionId, `fork-pause-all-goal:${randomUUID()}`, {
    ...agentSessionHostStatusBody(presentation),
    tone: 'warning'
  })

/** An active goal opens another turn while its own one runs or has just ended; one a person's Stop
 *  left idle does not, so it is not held and resume-all never starts it. */
async function goalRuns(host: StructuredAgentSessionHost, sessionId: string): Promise<boolean> {
  const { reads } = (await host.conversation(sessionId)).journal
  if ((await reads.threadGoalSource()).goal?.status !== 'active') {
    return false
  }
  const state = (await reads.newestTurn())?.state
  return state === 'running' || state === 'completed'
}

async function hold(host: StructuredAgentSessionHost, sessionId: string): Promise<void> {
  const { store, adapter, agents } = host.deps
  if (
    !isForkPauseAllEngaged() ||
    !host.loadedSessionIds().includes(sessionId) ||
    refuseThreadGoalUnsupported(adapter, agents, store.getRecord(sessionId)?.provider) ||
    !(await goalRuns(host, sessionId))
  ) {
    return
  }
  // Noted first: a crash in between leaves a goal that is not paused, which the release skips.
  held.add(sessionId)
  await save()
  if (await setGoal(host, sessionId, 'paused')) {
    await say(host, sessionId, 'goal-held')
    // Released while the pause was under way: nothing else would resume it.
    await resume(host, sessionId)
    return
  }
  held.delete(sessionId)
  await save()
  await say(host, sessionId, 'goal-not-held')
}

async function resume(host: StructuredAgentSessionHost, sessionId: string): Promise<void> {
  if (isForkPauseAllEngaged() || !held.delete(sessionId)) {
    return
  }
  await save()
  const { store } = host.deps
  // A closed chat keeps its paused goal; so does one whose goal was cleared or changed meanwhile.
  if (!store.getRecord(sessionId) || store.isSessionExplicitlyClosed(sessionId)) {
    return
  }
  const { reads } = (await host.conversation(sessionId)).journal
  if (
    (await reads.threadGoalSource()).goal?.status === 'paused' &&
    !(await setGoal(host, sessionId, 'active'))
  ) {
    await say(host, sessionId, 'goal-not-resumed')
  }
}

async function follow(): Promise<void> {
  await load()
  if (held.size > 0) {
    // A start reads the switch from its file; until then it counts as engaged.
    await installForkPauseAllState()
  }
  const host = getStructuredAgentSessionHost()
  if (isForkPauseAllEngaged()) {
    host?.loadedSessionIds().forEach((id) => inLane(id, (current) => hold(current, id)))
  } else if (host) {
    held.forEach((id) => inLane(id, (current) => resume(current, id)))
  }
}

/** Hook (structured-agent-session-publication-wiring.ts): watches the switch, once per process. */
export function installForkPauseAllGoalHold(): void {
  if (!unwatch) {
    const stops = [
      onForkPauseAllChanged(() => void follow()),
      onStructuredAgentSessionHostChanged(() => void follow())
    ]
    unwatch = () => stops.forEach((stop) => stop())
  }
}

/** Hook (the same file): a chat opened, or committed rows; a turn or goal row may show a running goal. */
export function forkPauseAllSeesGoal(sessionId: string, commit?: JournalWriterCommit): void {
  if (!isForkPauseAllEngaged()) {
    return
  }
  const rows = commit?.publication?.items
  if (
    !commit ||
    rows?.some(({ body }) => body.kind === 'turn' || (body.kind === 'status' && body.threadGoal))
  ) {
    inLane(sessionId, (host) => hold(host, sessionId))
  }
}

/** Tests: resolves once nothing is under way. */
export async function forkPauseAllGoalsSettled(): Promise<void> {
  while (lanes.size > 0) {
    await Promise.all(lanes.values())
  }
  await saving
}

/** Tests: forget what this process holds, as a restart does. */
export function resetForkPauseAllGoalHoldForTests(): void {
  held.clear()
  loading = null
  unwatch?.()
  unwatch = null
}
