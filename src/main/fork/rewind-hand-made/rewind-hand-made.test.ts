// Fork test (BAD-2233): a chat's rewind keeps a file its agent did not make or change until the person
// agrees to it by name. Real git and a real chat host: capture, the dialog's check, the rewind.
import { existsSync } from 'node:fs'
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { structuredPatch } from 'diff'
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
import { journalPayload } from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { turnCheckpointRef } from '../../native-chat/checkpoints/rewind-checkpoint-budget'
import { claudeJournalEditPatch } from '../../native-chat/transcript-decoding/claude-edit-patch'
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
let turns = 0
const row = (body: AgentJournalItemBody) =>
  rig.journal().appendItem(
    {
      provider: 'codex',
      threadId: 'thread-tools',
      turnId: `turn-${turns}`,
      ordinal: (rows += 1)
    },
    body,
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
const CREATED = 'File created successfully at: '
const agentWrote = (name: string, state: 'completed' | 'failed' = 'completed', answer = CREATED) =>
  row({
    kind: 'tool-call',
    name: 'Write',
    input: { file_path: at(name), content: 'agent\n' },
    state,
    output: journalPayload(`${answer}${at(name)}`)
  })
const agentEdited = (name: string) =>
  row({
    kind: 'tool-call',
    name: 'Edit',
    input: { file_path: at(name), old_string: 'a', new_string: 'b' },
    state: 'completed',
    output: journalPayload(`The file ${at(name)} has been updated.`)
  })
const agentMoved = (from: string, to: string) =>
  row({
    kind: 'tool-call',
    name: 'apply_patch',
    input: {
      patch: `*** Begin Patch\n*** Update File: ${at(from)}\n*** Move to: ${at(to)}\n@@\n-a\n+b\n*** End Patch`
    },
    state: 'completed'
  })

/** Claude's Write as it runs: the file on disk, its answer, and its patch from what the disk held. */
async function agentWrites(name: string, content: string, { patch = true } = {}) {
  const originalFile = existsSync(at(name)) ? await read(name) : null
  await writeFile(at(name), content)
  const input = { file_path: at(name), content }
  const { hunks } = structuredPatch(name, name, originalFile ?? content, content)
  const editPatch = claudeJournalEditPatch(
    { tool_use_result: { filePath: at(name), content, structuredPatch: hunks, originalFile } },
    input
  )
  await row({
    kind: 'tool-call',
    name: 'Write',
    input,
    state: 'completed',
    output: journalPayload(
      originalFile === null ? `${CREATED}${at(name)}` : `The file ${at(name)} has been updated.`
    ),
    ...(editPatch && patch ? { editPatch } : {})
  })
}

/** A turn is sent and answered; the checkpoint is taken before it. Returns the message's id. */
async function turn(): Promise<string> {
  await rig.settleAccepted(await rig.workingSend(), String((turns += 1)))
  const page = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!page.ok) {
    throw new Error('history refused')
  }
  return page.page.items.findLast(
    (item) => item.body.kind === 'message' && item.body.role === 'user'
  )!.itemId
}

/** As the window does: what it named is known to the host before the person answers. */
async function rewind(itemId: string, agreedFiles?: string[]) {
  await check(itemId)
  return confirm(itemId, agreedFiles)
}

async function confirm(itemId: string, agreedFiles?: string[]) {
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
    ],
    filesAgentMade: ['docs/made.txt', 'made.txt']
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

  expect(await confirm(itemId, agreed)).toMatchObject({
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
  await agentEdited('lib')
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

it('keeps and names a hand-made file the agent edited later, until the person agrees', async () => {
  const itemId = await turn()
  await writeFile(at('my-notes.txt'), 'by hand\n')
  await writeFile(at('whole.txt'), 'by hand\n')
  await turn()
  await writeFile(at('my-notes.txt'), 'by hand\nagent\n')
  await agentEdited('my-notes.txt')
  await agentWrote('whole.txt', 'completed', 'Updated: ')

  const named = {
    canRestoreFiles: true,
    filesUnsure: [
      { path: 'my-notes.txt', deletes: true },
      { path: 'whole.txt', deletes: true }
    ]
  }
  expect(await check(itemId)).toEqual(named)
  expect(await rewind(itemId, ['whole.txt'])).toMatchObject({
    ok: true,
    value: { filesRestored: true, filesHandMade: ['my-notes.txt'] }
  })
  expect(await read('my-notes.txt')).toBe('by hand\nagent\n')
  expect(existsSync(at('whole.txt'))).toBe(false)
})

it('names a file the agent made and edited, and takes it away while it holds only that', async () => {
  const itemId = await turn()
  for (const name of ['made.txt', 'shared.txt']) {
    await agentWrote(name)
    await row({
      kind: 'tool-call',
      name: 'Edit',
      input: { file_path: at(name), old_string: 'gent', new_string: 'gent $& two' },
      state: 'completed'
    })
  }
  await writeFile(at('made.txt'), 'agent $& two\n')
  await writeFile(at('shared.txt'), 'agent $& two\nby hand\n')

  expect(await check(itemId)).toEqual({
    canRestoreFiles: true,
    filesUnsure: [{ path: 'shared.txt', deletes: true }],
    filesAgentMade: ['made.txt']
  })
  await rewind(itemId)
  expect(existsSync(at('made.txt'))).toBe(false)
  expect(await read('shared.txt')).toBe('agent $& two\nby hand\n')
})

it('keeps and names a hand-made file that a command moved over one the agent made (BAD-2236)', async () => {
  const itemId = await turn()
  await writeFile(at('my-notes.txt'), 'by hand\n')
  await writeFile(at('agent-new.txt'), 'agent\n')
  await agentWrote('agent-new.txt')
  await rename(at('my-notes.txt'), at('agent-new.txt'))
  await row({
    kind: 'tool-call',
    name: 'Bash',
    input: { command: 'mv -f my-notes.txt agent-new.txt' },
    state: 'completed'
  })

  expect(await check(itemId)).toEqual({
    canRestoreFiles: true,
    filesUnsure: [{ path: 'agent-new.txt', deletes: true }]
  })
  expect(await rewind(itemId)).toMatchObject({
    ok: true,
    value: { filesRestored: true, filesHandMade: ['agent-new.txt'] }
  })
  expect(await read('agent-new.txt')).toBe('by hand\n')
})

it('deletes nothing that a list cut short did not name, and says what it kept (BAD-2236)', async () => {
  const itemId = await turn()
  await writeFile(at('app.txt'), 'agent\n')
  await agentWrote('app.txt', 'completed', 'Updated: ')
  await writeFile(at('made.txt'), 'agent\n')
  await agentWrote('made.txt')
  await writeFile(at('a-hand-made.txt'), 'by hand\n')
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort())
  const shown = await check(itemId)
  timeout.mockRestore()
  expect(shown).toEqual({ canRestoreFiles: true, filesListCut: true })

  expect(await confirm(itemId)).toMatchObject({
    ok: true,
    value: { filesRestored: true, filesHandMade: ['made.txt', 'a-hand-made.txt'] }
  })
  expect(await read('made.txt')).toBe('agent\n')
  expect(await read('app.txt')).toBe('one\n')
})

it('does not believe an agent that calls a file new when the snapshot before the turn has it', async () => {
  const itemId = await turn()
  await writeFile(at('my-notes.txt'), 'by hand\n')
  await turn()
  // As Codex reports a file it adds, also when it writes over one.
  for (const name of ['my-notes.txt', 'made.txt']) {
    await writeFile(at(name), 'agent\n')
    await row({
      kind: 'diff',
      path: at(name),
      patch: journalPayload(
        `diff --git a/${at(name)} b/${at(name)}\n--- /dev/null\n+++ b/${at(name)}\n@@ -0,0 +1,1 @@\n+agent`
      )
    })
  }

  expect(await check(itemId)).toEqual({
    canRestoreFiles: true,
    filesUnsure: [{ path: 'my-notes.txt', deletes: true }],
    filesAgentMade: ['made.txt']
  })
  await rewind(itemId)
  expect(await read('my-notes.txt')).toBe('agent\n')
  expect(existsSync(at('made.txt'))).toBe(false)
})

it('asks about a file the agent moved, and puts the one the message had back', async () => {
  const itemId = await turn()
  await writeFile(at('my-notes.txt'), 'by hand\n')
  await turn()
  await rename(at('my-notes.txt'), at('renamed.txt'))
  await agentMoved('my-notes.txt', 'renamed.txt')
  await rename(at('app.txt'), at('main.txt'))
  await agentMoved('app.txt', 'main.txt')

  expect(await check(itemId)).toEqual({
    canRestoreFiles: true,
    filesUnsure: [
      { path: 'main.txt', deletes: true },
      { path: 'renamed.txt', deletes: true }
    ]
  })
  await rewind(itemId, ['main.txt'])
  expect(await read('renamed.txt')).toBe('by hand\n')
  expect(await read('app.txt')).toBe('one\n')
  expect(existsSync(at('main.txt'))).toBe(false)
})

it('a second rewind does not take a hand-made file for one the first took away', async () => {
  const first = await turn()
  const second = await turn()
  await writeFile(at('notes.txt'), 'agent\n')
  await agentWrote('notes.txt')
  await rewind(second)
  expect(existsSync(at('notes.txt'))).toBe(false)
  await writeFile(at('notes.txt'), 'by hand\n')

  expect(await check(first)).toEqual({
    canRestoreFiles: true,
    filesUnsure: [{ path: 'notes.txt', deletes: true }]
  })
  expect(await rewind(first)).toMatchObject({ ok: true, value: { filesRestored: true } })
  expect(await read('notes.txt')).toBe('by hand\n')
})

const PLAN = '# Plan\n\n- one\n- two\n- three\n- four\n- five\n'

it("asks about a file with a person's text for good, also once the agent rewrote it whole (BAD-2236)", async () => {
  const itemId = await turn()
  for (const name of ['paragraph.md', 'line.md', 'moved-over.md', 'dropped.md', 'again.md']) {
    await agentWrites(name, PLAN)
  }
  await writeFile(at('paragraph.md'), `${PLAN}\nWritten by hand.\n`)
  await writeFile(at('line.md'), PLAN.replace('- three', '- three, by hand'))
  await writeFile(at('mine.md'), 'by hand\n')
  await rename(at('mine.md'), at('moved-over.md'))
  await writeFile(at('dropped.md'), `${PLAN}\nWritten by hand.\n`)
  await writeFile(at('again.md'), `${PLAN}\nWritten by hand.\n`)
  await turn()
  await agentWrites('paragraph.md', `${PLAN.replace('# Plan', '# New')}\nWritten by hand.\n`)
  await agentWrites(
    'line.md',
    PLAN.replace('- three', '- three, by hand').replace('# Plan', '# New')
  )
  await agentWrites('moved-over.md', '# New\nby hand\n')
  await agentWrites('dropped.md', PLAN)
  // Taken away and made anew under the same name, with the person's text copied.
  await rm(at('again.md'))
  await turn()
  await agentWrites('again.md', `# New\n\nWritten by hand.\n`)
  await turn()
  await agentWrites('paragraph.md', `# Newer\n\nWritten by hand.\n`)

  const names = ['again.md', 'dropped.md', 'line.md', 'moved-over.md', 'paragraph.md']
  expect(await check(itemId)).toEqual({
    canRestoreFiles: true,
    filesUnsure: names.map((name) => ({ path: name, deletes: true }))
  })
  expect(await rewind(itemId)).toMatchObject({
    ok: true,
    value: { filesRestored: true, filesHandMade: names }
  })
  expect(await read('paragraph.md')).toBe('# Newer\n\nWritten by hand.\n')
})

it('asks about a file a person changed in the middle of a turn, once the agent rewrote it (BAD-2236)', async () => {
  const itemId = await turn()
  // The person's text far from the agent's change, in its rows, and dropped again by the agent.
  for (const name of ['far.md', 'near.md', 'dropped.md', 'no-patch.md']) {
    await agentWrites(name, PLAN)
  }
  await writeFile(at('far.md'), `${PLAN}\nWritten by hand.\n`)
  await writeFile(at('near.md'), PLAN.replace('- one', '- one, by hand'))
  await writeFile(at('dropped.md'), `${PLAN}\nWritten by hand.\n`)
  await agentWrites('far.md', `${PLAN.replace('# Plan', '# New')}\nWritten by hand.\n`)
  await agentWrites('near.md', PLAN.replace('- one', '- one, by hand').replace('# Plan', '# New'))
  await agentWrites('dropped.md', PLAN)
  // The chat does not say what the rewrite replaced.
  await agentWrites('no-patch.md', '# New\n', { patch: false })

  expect(await check(itemId)).toEqual({
    canRestoreFiles: true,
    filesUnsure: ['dropped.md', 'far.md', 'near.md', 'no-patch.md'].map((name) => ({
      path: name,
      deletes: true
    }))
  })
  await rewind(itemId)
  expect(await read('far.md')).toBe(`${PLAN.replace('# Plan', '# New')}\nWritten by hand.\n`)
})

it("asks about the agent's files when a snapshot after them failed (BAD-2236)", async () => {
  const itemId = await turn()
  await agentWrites('before.md', PLAN)
  const failed = await turn()
  await agentWrites('after.md', PLAN)
  await turn()
  await agentWrites('last.md', PLAN)
  git('update-ref', '-d', turnCheckpointRef(SESSION, failed))

  expect(await check(itemId)).toEqual({
    canRestoreFiles: true,
    filesUnsure: [
      { path: 'after.md', deletes: true },
      { path: 'before.md', deletes: true }
    ],
    filesAgentMade: ['last.md']
  })
})

it('asks nothing about files that only the agent made and edited, over many turns (BAD-2236)', async () => {
  const commit = ['-c', 'user.name=T', '-c', 'user.email=t@example.test', 'commit', '-q']
  const source = path.join(path.dirname(repo), 'nested')
  git('clone', '-q', repo, source)
  git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', source, 'nested')
  git(...commit, '-m', 'a submodule')
  const itemId = await turn()
  await mkdir(at('docs'))
  const names = ['a.md', 'b.md', 'c.md', 'docs/d.md', 'e.md', 'f.md', 'nested/g.md']
  for (const name of names) {
    await agentWrites(name, name === 'e.md' ? '' : PLAN)
  }
  await agentWrites('b.md', PLAN.replace('# Plan', '# New'))
  await turn()
  await agentWrites('b.md', PLAN.replace('- five', '- six\n\t- tab  \n'))
  await agentWrites('c.md', PLAN)
  await agentWrites('e.md', PLAN)
  await writeFile(at('f.md'), PLAN.replace('- two', '- 2'))
  await row({
    kind: 'tool-call',
    name: 'Edit',
    input: { file_path: at('f.md'), old_string: '- two', new_string: '- 2' },
    state: 'completed'
  })
  await turn()
  await agentWrites('b.md', '# Newer, no last line end')
  await agentWrites('docs/d.md', 'other\n')
  await agentWrites('f.md', PLAN)
  await agentWrites('nested/g.md', 'other\n')
  await turn()

  expect(await check(itemId)).toEqual({ canRestoreFiles: true, filesAgentMade: names })
  await rewind(itemId)
  expect(names.filter((name) => existsSync(at(name)))).toEqual([])
})
