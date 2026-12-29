// Fork test (BAD-2233): a chat's rewind keeps a file its agent did not make or change until the person
// agrees to it by name. Real git and a real chat host: capture, the dialog's check, the rewind.
import { existsSync } from 'node:fs'
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '#shared/agent-session/journal/agent-session-journal-types'
import { computeAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'

installRealWorkerThreadChildProcesses()

let rig: QueuedMessageTestRig
let repo = ''

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' })
const at = (name: string) => path.join(repo, name)
const read = (name: string) => readFile(at(name), 'utf8')

beforeEach(async () => {
  vi.stubEnv('GIT_CONFIG_GLOBAL', process.platform === 'win32' ? 'NUL' : '/dev/null')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  rig = await createQueuedMessageTestRig({
    rewind: async () => ({ ok: true }),
    recoverRewind: async () => ({ ok: true }),
    hostDeps: { resolveWorkspacePath: async () => repo },
    beforeAttach: (_host, root) => (repo = path.join(root, 'repo'))
  })
  await mkdir(repo)
  repo = await realpath(repo)
  await writeFile(at('app.txt'), 'one\n')
  await writeFile(at('todo.txt'), 'one\n')
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('-c', 'user.name=T', '-c', 'user.email=t@example.test', 'commit', '-q', '-m', 'base')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rig.dispose()
})

let rows = 0
const row = (body: AgentJournalItemBody) =>
  rig.journal().appendItem(
    {
      provider: 'codex',
      threadId: 'thread-tools',
      turnId: 'turn-one',
      ordinal: (rows += 1)
    },
    body,
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
const agentWrote = (name: string, state: 'completed' | 'failed' = 'completed') =>
  row({
    kind: 'tool-call',
    name: 'Write',
    input: { file_path: at(name), content: 'agent\n' },
    state
  })

/** A turn is sent and answered; the checkpoint is taken before it. Returns the message's id. */
async function turn(): Promise<string> {
  await rig.settleAccepted(await rig.workingSend(), 'one')
  const page = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!page.ok) {
    throw new Error('history refused')
  }
  return page.page.items.find((item) => item.body.kind === 'message')!.itemId
}

async function rewind(itemId: string, agreedFiles?: string[]) {
  const { epoch } = await rig.journal().reads.cursor()
  const fields = {
    itemId,
    expectedEpoch: epoch,
    restoreFiles: true,
    ...(agreedFiles ? { agreedFiles } : {})
  }
  return rig.host.mutations.rewind(QUEUED_RIG_CALLER, {
    envelope: {
      sessionId: SESSION,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: rig.store.getConversation(SESSION)!.currentFence,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.rewind',
        sessionId: SESSION,
        fields
      })
    },
    ...fields
  })
}

const check = (itemId: string) => rig.host.checkRewindCheckpoint(SESSION, itemId)

it('keeps a hand-made file and names it, and takes away what the agent made', async () => {
  const itemId = await turn()
  await writeFile(at('app.txt'), 'agent\n')
  await agentWrote('app.txt')
  await writeFile(at('made.txt'), 'agent\n')
  await agentWrote('made.txt')
  // By hand: a new file, one in a new folder beside the agent's, and an edit of a committed file.
  await writeFile(at('notes.txt'), 'by hand\n')
  await mkdir(at('docs'))
  await writeFile(at('docs/made.txt'), 'agent\n')
  await agentWrote('docs/made.txt')
  await writeFile(at('docs/plan.txt'), 'by hand\n')
  await writeFile(at('todo.txt'), 'by hand\n')

  expect(await check(itemId)).toEqual({
    canRestoreFiles: true,
    filesUnsure: [
      { path: 'docs/plan.txt', deletes: true },
      { path: 'notes.txt', deletes: true },
      { path: 'todo.txt', deletes: false }
    ]
  })
  // The check only looks.
  expect(await read('app.txt')).toBe('agent\n')
  expect(existsSync(at('made.txt'))).toBe(true)

  const result = await rewind(itemId)
  expect(result).toMatchObject({
    ok: true,
    value: { filesRestored: true, filesHandMade: ['docs/plan.txt', 'notes.txt', 'todo.txt'] }
  })
  expect(await read('app.txt')).toBe('one\n')
  expect(existsSync(at('made.txt'))).toBe(false)
  expect(existsSync(at('docs/made.txt'))).toBe(false)
  expect(await read('notes.txt')).toBe('by hand\n')
  expect(await read('docs/plan.txt')).toBe('by hand\n')
  expect(await read('todo.txt')).toBe('by hand\n')
})

it('rewinds only the files agreed to by name, not one made after the question', async () => {
  const itemId = await turn()
  await writeFile(at('from-a-command.txt'), 'agent\n')
  await writeFile(at('todo.txt'), 'agent\n')
  const asked = await check(itemId)
  const agreed = asked.canRestoreFiles ? asked.filesUnsure!.map((file) => file.path) : []
  await writeFile(at('later.txt'), 'by hand\n')

  expect(await rewind(itemId, agreed)).toMatchObject({
    ok: true,
    value: { filesRestored: true, filesHandMade: ['later.txt'] }
  })
  expect(existsSync(at('from-a-command.txt'))).toBe(false)
  expect(await read('todo.txt')).toBe('one\n')
  expect(await read('later.txt')).toBe('by hand\n')
})

it('does not take a refused write, or a file the agent deleted, for its own', async () => {
  const itemId = await turn()
  await agentWrote('notes.txt', 'failed')
  await writeFile(at('notes.txt'), 'by hand\n')
  await agentWrote('draft.txt')
  await row({
    kind: 'tool-call',
    name: 'apply_patch',
    input: { patch: `*** Begin Patch\n*** Delete File: ${at('draft.txt')}\n*** End Patch` },
    state: 'completed'
  })
  await writeFile(at('draft.txt'), 'by hand\n')

  await rewind(itemId)
  expect(await read('notes.txt')).toBe('by hand\n')
  expect(await read('draft.txt')).toBe('by hand\n')
})

it('leaves a hand-made file that took the place of a folder, and a folder that took a file, and rewinds the rest', async () => {
  await mkdir(at('lib'))
  await writeFile(at('lib/x.txt'), 'one\n')
  const itemId = await turn()
  await rm(at('lib'), { recursive: true })
  await writeFile(at('lib'), 'by hand\n')
  await rm(at('todo.txt'))
  await mkdir(at('todo.txt'))
  await writeFile(at('todo.txt/list.txt'), 'by hand\n')
  await writeFile(at('app.txt'), 'agent\n')
  await agentWrote('app.txt')

  expect(await rewind(itemId)).toMatchObject({
    ok: true,
    value: { filesRestored: true, filesHandMade: ['lib', 'todo.txt/list.txt'] }
  })
  expect(await read('app.txt')).toBe('one\n')
  expect(await read('lib')).toBe('by hand\n')
  expect(await read('todo.txt/list.txt')).toBe('by hand\n')
})
