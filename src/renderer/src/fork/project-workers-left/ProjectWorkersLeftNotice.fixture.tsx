import { defineFixture } from '../../component-fixtures/component-fixture'
import { RepositoryRemoveProjectSection } from '@/components/settings/repository/RepositoryRemoveProjectSection'
import type { ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import type { ForkProjectWorkerLeft } from '#shared/fork/project-workers-left'

const repo: Repo = { id: 'lab', path: '/srv/lab', displayName: 'lab', badgeColor: '', addedAt: 1 }
const setup: ProjectHostSetup = {
  id: 'lab-setup',
  projectId: 'lab-project',
  hostId: 'local',
  repoId: repo.id,
  path: repo.path,
  displayName: repo.displayName,
  setupState: 'ready',
  setupMethod: 'imported-existing-folder',
  createdAt: 0,
  updatedAt: 0
}

function answerWorkers(workers: readonly ForkProjectWorkerLeft[]): void {
  const call = async ({ method }: { method: string }) => {
    const result = method === 'fork.projectWorkersLeft.read' ? { workers } : { notStopped: [] }
    return { id: 'fixture', ok: true as const, result, _meta: { runtimeId: 'fixture' } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the notice makes only these two calls.
  window.api.runtime.call = call as unknown as typeof window.api.runtime.call
}

function removeQuestion(workers: readonly ForkProjectWorkerLeft[]) {
  return defineFixture({
    width: 640,
    store: { repos: [repo] },
    setup: () => answerWorkers(workers),
    render: () => (
      <div className="h-[440px] bg-background">
        <RepositoryRemoveProjectSection
          repo={repo}
          setups={[setup]}
          removalScope="project"
          forceVisible
          removeProject={() => {}}
        />
      </div>
    )
  })
}

const NAMES = ['Price check', 'Compare the sample pages', 'Docs', 'Lint', 'Icons', 'Release notes']

export const workers = removeQuestion([
  { dispatchId: 'a', name: 'Price check', project: 'shop' },
  { dispatchId: 'b', name: 'Compare the sample pages', project: null, server: 'Build server' }
])
export const manyWorkers = removeQuestion(
  NAMES.map((name) => ({ dispatchId: name, name, project: 'shop' }))
)
export const noWorker = removeQuestion([])
