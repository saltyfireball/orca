// BAD-2107: Orca terminals for session-caller-process.test.ts: one the real spawn commit registers, a
// line typed there under the host's own watch, a job left running there, and a real shell.
import { spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { publishCommittedPtySpawn } from '../../ipc/pty/spawn/spawn-commit-publication'
import { defineMethod } from '../../runtime/rpc/core'
import { setForkPaneProcessTable, type ProcessRow } from '../pairing-person/pane-process-snapshot'
import { standInCliEnv } from '../pairing-person/socket-cli-stand-in.test-fixture'
import { forkWatchAgentTyping } from '../pairing-person/terminal-agent-typed-methods'

const LEAF = '11111111-1111-4111-8111-111111111111'
/** Every pane start ends at this commit; the shell it registers is process `pid`. */
export const OPEN_PANE = defineMethod({
  name: 'test.openPane',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: lazyZodSchema(() => z.object({ pane: z.string(), pid: z.number() })),
  handler: async ({ pane, pid }) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the commit reads only these fields of a plain shell spawn with no runtime.
    publishCommittedPtySpawn({
      state: {
        deps: { sendPtySpawnedToRenderer: () => {} },
        args: { cols: 80, rows: 24 },
        result: { id: pane, pid }
      },
      nativeWindowsConptySpawn: false,
      seedPaneKey: null,
      registration: { store: undefined, worktreeId: null, freshSpawn: true },
      preAllocatedHandle: null,
      paneKey: `tab-${pane}:${LEAF}`,
      resumeArgvDropped: false,
      codexLaunchEnv: undefined,
      initiallyHidden: false,
      hiddenDelivery: 'runtime-owned',
      response: { id: pane }
    } as never)
    return { pane }
  }
})
/** The host's own watch over terminal.send, around a send that reaches no terminal. */
export const TYPE_LINE = forkWatchAgentTyping([
  defineMethod({
    name: 'terminal.send',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: lazyZodSchema(() => z.object({ terminal: z.string(), text: z.string() })),
    handler: async ({ terminal }) => ({ send: { handle: terminal, accepted: true } })
  })
])

/** The host's process table: shell `pane` runs `job` (in the background unless it says otherwise). */
export function paneWithJob(
  pane: number,
  job: Partial<ProcessRow> & { pid: number },
  command: string
): void {
  const rows: ProcessRow[] = [
    { pid: pane, ppid: process.pid, started: 'pane', foreground: false },
    { ppid: pane, started: 'job', foreground: false, ...job }
  ]
  setForkPaneProcessTable({
    rows: async () => [...rows],
    started: async (pid) => rows.find((row) => row.pid === pid)?.started ?? null,
    runs: (pid) => rows.some((row) => row.pid === pid),
    command: async (pid) => (pid === job.pid ? command : null),
    resolutionMs: 0
  })
}

/** A plain shell standing in for a chat's agent: each call runs a node stand-in CLI as its child. */
export function agentShell(children: ChildProcess[], argv0 = 'bash') {
  const shell = spawn(
    'bash',
    [
      '-c',
      'while read -r at; do read -r body; STAND_IN_ENDPOINT="$at" STAND_IN_REQUEST="$body" "$STAND_IN_NODE" -e "$STAND_IN_CLIENT"; echo; done'
    ],
    { argv0, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ...standInCliEnv('', {}) } }
  )
  children.push(shell)
  const replies = createInterface({ input: shell.stdout })[Symbol.asyncIterator]()
  return {
    pid: shell.pid!,
    call: async (endpoint: string, request: object): Promise<unknown> => {
      shell.stdin.write(`${endpoint}\n${JSON.stringify(request)}\n`)
      return JSON.parse((await replies.next()).value ?? 'null')
    }
  }
}
