// BAD-2204: a one-click Create PR may not commit and push a secret file before the person has seen
// its name. The host's reply goes through the real generation client and the real branch step.
import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import { runCreatePrIntentBranchPrep } from '@/components/right-sidebar/source-control/review/create-pr-intent-branch-prep'
import { generateRuntimeCommitMessage } from '@/runtime/source-control/git/runtime-git-generation-client'
import { forkWithheldFilesStop } from './withheld-files-notice'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function hostAnswers(withheldSecretFiles?: string[]): void {
  const reply = { success: true, message: 'Add settings', withheldSecretFiles }
  vi.stubGlobal('window', { api: { git: { generateCommitMessage: async () => reply } } })
}

async function createPr(worktreePath: string) {
  const commit = vi.fn(async () => true)
  const notices: string[] = []
  let draft = ''
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the step reads.
  const input = {
    generateCommitMessageForCreatePrIntent: async () => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the local call reads only these.
      const context = { target: { kind: 'local' }, worktreePath } as never
      const result = await generateRuntimeCommitMessage(context)
      return result.success
        ? { ok: true, message: result.message, stop: forkWithheldFilesStop(result) }
        : { ok: false }
    },
    handleCommit: commit,
    operationStore: { getState: () => ({ draft: '' }) },
    operationTarget: {},
    runRemoteAction: vi.fn(),
    setCreatePrIntentNotice: (notice: { message: string } | null) =>
      notices.push(notice?.message ?? ''),
    snapshot: {
      abortIfStale: () => false,
      refreshIntentSnapshot: async () => true,
      stageLatestIntentPaths: async () => true,
      entries: [{ path: '.env', area: 'staged', status: 'added' }]
    },
    token: {},
    updateCommitDraft: (next: string) => (draft = next)
  } as never
  const goesOn = await runCreatePrIntentBranchPrep(input)
  return { goesOn, commits: commit.mock.calls.length, last: notices.at(-1), draft }
}

it('names the staged secret file and commits only when the person starts Create PR again', async () => {
  const shown = vi.spyOn(toast, 'warning').mockReturnValue('id')
  hostAnswers(['.env'])
  const first = await createPr('/work/a')
  expect(first).toMatchObject({ goesOn: false, commits: 0, draft: 'Add settings' })
  expect(first.last).toContain('.env')
  expect(shown.mock.calls[0][0]).toContain('.env')
  expect(await createPr('/work/a')).toMatchObject({ goesOn: true, commits: 1 })
})

it('goes straight through when nothing was left out', async () => {
  const shown = vi.spyOn(toast, 'warning').mockReturnValue('id')
  hostAnswers()
  expect(await createPr('/work/b')).toMatchObject({ goesOn: true, commits: 1 })
  expect(shown).not.toHaveBeenCalled()
})
