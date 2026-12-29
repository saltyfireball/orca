// @vitest-environment happy-dom
// BAD-2204: a Create PR that writes its own title and body may not create the review before the person
// has seen the names of the secret files on the branch. The real hooks run; the host's reply and the
// call that creates the review are stand-ins.
import { act, cleanup, renderHook } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useChecksPanelGeneration } from '@/components/right-sidebar/checks-panel/review-actions/use-checks-panel-generation'
import { useCreatePullRequestFieldGeneration } from '@/components/right-sidebar/hosted-review/creation/use-create-pull-request-field-generation'
import { useGenerateBeforeCreatePullRequest } from '@/components/right-sidebar/hosted-review/creation/use-generate-before-create-pull-request'
import { getWorktreeOperationStore } from '@/components/right-sidebar/source-control/panel/worktree-operation-store'
import { useSourceControlCreatePrIntentReview } from '@/components/right-sidebar/source-control/review/use-create-pr-intent-review'
import { useSourceControlPullRequestGeneration } from '@/components/right-sidebar/source-control/review/use-pull-request-generation'
import { useAppStore } from '@/store'
import { getPullRequestGenerationRecordKey } from '@/store/slices/hosted-review/generation/pull-request-generation'

const SEED = { base: 'main', title: 'feature', body: '', draft: false }
const WRITTEN = { base: 'main', title: 'Add settings', body: 'Why', draft: false }
const REVISIONS = { base: 0, title: 0, body: 0, draft: 0 }
const LOCAL = { kind: 'local' }
// An agent is chosen for pull request texts, so Create PR writes them itself.
const REPO = {
  id: 'r',
  path: '/work/r',
  sourceControlAi: { actionOverrides: { pullRequest: { agentId: 'claude' } } }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller gives the fields its hook reads.
const part = (fields: object): never => fields as never

let answered = 0
let warned = vi.fn()

beforeEach(() => {
  answered = 0
  warned = vi.fn(() => 'id')
  vi.spyOn(toast, 'warning').mockImplementation(warned)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function hostAnswers(withheldSecretFiles?: string[]): void {
  const generatePullRequestFields = async () => {
    answered += 1
    return { success: true, fields: WRITTEN, withheldSecretFiles }
  }
  vi.stubGlobal('api', { ...window.api, git: { generatePullRequestFields } })
}

function oneClick(worktreePath: string) {
  const create = vi.fn(async (_path: string, _input: object) => ({
    ok: true,
    number: 1,
    url: 'https://example.com/1'
  }))
  const store = getWorktreeOperationStore(worktreePath, null, undefined)
  const token = {
    repoId: 'r',
    worktreeId: worktreePath,
    worktreePath,
    branch: 'feature',
    provider: 'github',
    baseRef: 'main',
    pinnedCopy: null,
    startedAt: 1
  }
  store.setState({ createPrIntentRun: part(token), createPrIntentTarget: token })
  const { result } = renderHook(() =>
    useSourceControlCreatePrIntentReview(
      part({
        activeRepo: REPO,
        createHostedReview: create,
        getCreatePrIntentOperationTarget: () => ({
          target: LOCAL,
          worktreeId: worktreePath,
          worktreePath
        }),
        handlePullRequestCreated: async () => {},
        hostedReviewCreateCopy: { reviewLabel: 'pull request' },
        operationStore: store,
        prBase: 'main',
        prBody: ''
      })
    )
  )
  const press = () =>
    act(() =>
      result.current.createHostedReviewForCreatePrIntent(
        part(token),
        part({ provider: 'github', canCreate: true })
      )
    )
  return { create, press, notice: () => store.getState().createPrIntentNotice?.message }
}

type Generate = Parameters<
  typeof useGenerateBeforeCreatePullRequest
>[0]['generatePullRequestFields']

type UseForm = (worktreePath: string, generationKey: string) => Generate

const useSourceControlForm: UseForm = (worktreePath) => {
  const store = useAppStore.getState()
  const { handleGeneratePullRequestFieldsForActive: run } = useSourceControlPullRequestGeneration(
    part({
      activeRepo: REPO,
      activeRepoTarget: LOCAL,
      activeWorktreeId: null,
      allocatePullRequestGenerationRequestId: store.allocatePullRequestGenerationRequestId,
      branchName: 'feature',
      hostedReviewCreateProvider: 'github',
      refreshGitStatusAfterPullRequestGeneration: async () => {},
      setPullRequestGenerationRecord: store.setPullRequestGenerationRecord,
      updatePullRequestGenerationRecord: store.updatePullRequestGenerationRecord,
      worktreePath
    })
  )
  return (overrides, options) => run(SEED, REVISIONS, overrides, options)
}

const useChecksPanelForm: UseForm = (activeWorktreePath, activePullRequestGenerationKey) => {
  const { handleGeneratePullRequestFieldsForActive: run } = useChecksPanelGeneration(
    part({
      workspace: {
        activeWorktreeId: null,
        activeWorktreePath,
        branch: 'feature',
        ownerTarget: LOCAL,
        repo: REPO
      },
      creation: { prGenerationRecords: {} },
      eligibility: {
        activePullRequestGenerationKey,
        hostedReviewCreateProvider: 'github',
        prCreationDefaults: {}
      }
    })
  )
  return (overrides, options) => run(SEED, REVISIONS, overrides, options)
}

const useOwnFieldsForm: UseForm = (worktreePath) =>
  useCreatePullRequestFieldGeneration(
    part({
      ...SEED,
      resolvedPullRequestAi: { ok: true },
      worktreeId: null,
      worktreePath,
      repo: REPO,
      target: LOCAL,
      eligibility: { provider: 'github' },
      resolvedPrDefaults: {},
      applyGeneratedFields: (fields: object) => fields,
      generating: false,
      setGenerating: () => {},
      setGenerateError: () => {},
      initializedFromEligibilityRef: { current: null },
      autoGeneratedForKeyRef: { current: null },
      generateInFlightRef: { current: false },
      generationRequestIdRef: { current: 0 },
      generationSeedRef: { current: null },
      fieldRevisionsRef: { current: REVISIONS }
    })
  ).handleGenerate

const FORMS: [string, UseForm][] = [
  ['the Source Control form', useSourceControlForm],
  ['the Checks panel', useChecksPanelForm],
  ['a form that keeps its own fields', useOwnFieldsForm]
]

function form(useForm: UseForm, worktreePath: string) {
  const create = vi.fn(async (_stacked?: boolean, _fields?: object) => {})
  const generationKey = getPullRequestGenerationRecordKey({
    worktreeId: null,
    worktreePath,
    repoId: 'r',
    branch: 'feature',
    ownerHostId: null
  })
  const { result } = renderHook(() =>
    useGenerateBeforeCreatePullRequest({
      aiGenerationEnabled: true,
      canCreate: true,
      clearCreateError: () => {},
      createPullRequest: create,
      fields: SEED,
      fieldRevisions: REVISIONS,
      fieldsInitialized: true,
      fieldsAreSeedPlaceholders: true,
      generatePullRequestFields: useForm(worktreePath, generationKey ?? ''),
      generationKey,
      repo: part(REPO)
    })
  )
  return { create, press: () => act(() => result.current.handleCreatePullRequest()) }
}

it('one-click Create PR names the file and creates the review only when started again', async () => {
  hostAnswers(['.env'])
  const { create, press, notice } = oneClick('/work/one')
  expect(await press()).toBe(false)
  expect(answered).toBe(1)
  expect(create).not.toHaveBeenCalled()
  expect(notice()).toContain('.env')
  expect(warned.mock.calls).toEqual([[expect.stringContaining('.env'), expect.anything()]])

  expect(await press()).toBe(true)
  expect(create.mock.calls).toEqual([
    ['/work/r', expect.objectContaining({ title: 'Add settings', body: 'Why' })]
  ])
})

it('one-click Create PR goes straight through when nothing was left out', async () => {
  hostAnswers()
  const { create, press } = oneClick('/work/two')
  expect(await press()).toBe(true)
  expect(create).toHaveBeenCalledTimes(1)
})

it.each(FORMS)('%s fills in the text and waits for a second press', async (name, useForm) => {
  hostAnswers(['.env'])
  const { create, press } = form(useForm, `/work/${name}`)
  await press()
  expect(answered).toBe(1)
  expect(create).not.toHaveBeenCalled()
  expect(warned.mock.calls).toEqual([[expect.stringContaining('.env'), expect.anything()]])
  await press()
  expect(create.mock.calls).toEqual([[false, expect.objectContaining({ title: 'Add settings' })]])

  hostAnswers()
  const clean = form(useForm, `/work/clean/${name}`)
  await clean.press()
  expect(clean.create).toHaveBeenCalledTimes(1)
})
