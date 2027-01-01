// BAD-2369 (FORK.md): which workers a project about to be removed leaves in other projects, asked of
// each computer that holds it, and the stop of them once the project is gone.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { oneLine } from '#shared/fork/automations-left'
import type { ForkProjectWorkerLeft } from '#shared/fork/project-workers-left'

export type RemovedProject = { repoId: string; hostId: ExecutionHostId }

export type WorkersLeftOnHost = {
  target: RuntimeClientTarget
  projects: RemovedProject[]
  workers: ForkProjectWorkerLeft[]
}

export async function readProjectWorkersLeft(
  projects: readonly RemovedProject[]
): Promise<WorkersLeftOnHost[]> {
  const byHost = new Map<string, { target: RuntimeClientTarget; projects: RemovedProject[] }>()
  for (const project of projects) {
    const target = ipcOrRuntimeTargetForHostId(project.hostId)
    if (target) {
      const key = target.kind === 'environment' ? target.environmentId : ''
      const host = byHost.get(key) ?? { target, projects: [] }
      host.projects.push(project)
      byHost.set(key, host)
    }
  }
  const reads = [...byHost.values()].map(async (host): Promise<WorkersLeftOnHost[]> => {
    try {
      const { workers } = await callRuntimeRpc(
        host.target,
        'fork.projectWorkersLeft.read',
        {
          projects: host.projects.map(({ repoId, hostId }) =>
            // A server knows its own row by another host id than this window does.
            host.target.kind === 'environment' ? { repoId } : { repoId, hostId }
          )
        },
        { timeoutMs: 15_000 }
      )
      return workers.length > 0 ? [{ ...host, workers }] : []
    } catch {
      // An older or silent computer never holds up the removal.
      return []
    }
  })
  return (await Promise.all(reads)).flat()
}

const NAMES_SHOWN = 5

function described({ name, project, server }: ForkProjectWorkerLeft): string {
  const worker = `"${oneLine(name)}"`
  const place = server ?? project
  return place
    ? translate('fork.projectWorkersLeft.workerIn', '{{worker}} in {{place}}', {
        worker,
        place: oneLine(place)
      })
    : worker
}

export function projectWorkersLeftLine(found: readonly WorkersLeftOnHost[]): string {
  const workers = found.flatMap((host) => host.workers)
  const names = workers.slice(0, NAMES_SHOWN).map(described).join(', ')
  return workers.length > NAMES_SHOWN
    ? translate('fork.projectWorkersLeft.namesMore', '{{names}} and {{more}} more', {
        names,
        more: workers.length - NAMES_SHOWN
      })
    : names
}

/** Stops the named workers of each computer whose projects are all gone; a removal that failed stops none. */
export async function stopProjectWorkersLeft(
  found: readonly WorkersLeftOnHost[],
  isGone: (project: RemovedProject) => boolean
): Promise<void> {
  const failed: ForkProjectWorkerLeft[] = []
  for (const { target, projects, workers } of found) {
    if (!projects.every(isGone)) {
      continue
    }
    try {
      const { notStopped } = await callRuntimeRpc(
        target,
        'fork.projectWorkersLeft.stop',
        { dispatchIds: workers.map(({ dispatchId }) => dispatchId) },
        { timeoutMs: 120_000 }
      )
      failed.push(...workers.filter(({ dispatchId }) => notStopped.includes(dispatchId)))
    } catch {
      failed.push(...workers)
    }
  }
  if (failed.length > 0) {
    toast.error(
      translate('fork.projectWorkersLeft.stopFailed', 'Some workers may still be running'),
      { description: failed.map(described).join(', ') }
    )
  }
}
