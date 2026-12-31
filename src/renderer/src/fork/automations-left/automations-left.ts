// BAD-2329 (FORK.md): which automations a removed workspace or an archived chat leaves, over the hosts
// they are stored on, and the toast where no dialog has room to ask.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { AutomationListResult } from '#shared/automations/ownership/automation-list-scope'
import {
  automationLeftNames,
  automationsLeftBy,
  pauseAutomationsLeft,
  type AutomationLeft,
  type AutomationsLeftBy
} from '#shared/fork/automations-left'

export type LeavingWorkspace = {
  id: string
  hostId?: ExecutionHostId | null
  /** The name a removal target uses for the same host. */
  executionHostId?: ExecutionHostId | null
}

/** The automations one host stores. */
export type AutomationsLeftOnHost = {
  target: RuntimeClientTarget
  by: AutomationsLeftBy
  left: AutomationLeft[]
}

async function listOn(target: RuntimeClientTarget): Promise<AutomationListResult> {
  return callRuntimeRpc<Extract<RpcResultByMethod['automation.list'], AutomationListResult>>(
    target,
    'automation.list',
    undefined,
    { timeoutMs: 15_000 }
  )
}

async function readOnHost(
  target: RuntimeClientTarget,
  by: AutomationsLeftBy
): Promise<AutomationsLeftOnHost[]> {
  try {
    const left = automationsLeftBy(await listOn(target), by)
    return left.length > 0 ? [{ target, by, left }] : []
  } catch {
    // A host that cannot say never holds up the removal.
    return []
  }
}

export async function readAutomationsLeftByWorkspaces(
  workspaces: readonly LeavingWorkspace[]
): Promise<AutomationsLeftOnHost[]> {
  const byHost = new Map<string, { target: RuntimeClientTarget; workspaceIds: string[] }>()
  for (const { id, hostId, executionHostId } of workspaces) {
    const target = ipcOrRuntimeTargetForHostId(hostId ?? executionHostId ?? 'local')
    if (target) {
      const key = target.kind === 'environment' ? target.environmentId : ''
      const host = byHost.get(key) ?? { target, workspaceIds: [] }
      host.workspaceIds.push(id)
      byHost.set(key, host)
    }
  }
  const read = [...byHost.values()].map(({ target, workspaceIds }) =>
    readOnHost(target, { workspaceIds })
  )
  return (await Promise.all(read)).flat()
}

export function automationsLeftLine(found: readonly AutomationsLeftOnHost[]): string {
  const { names, more } = automationLeftNames(found.flatMap(({ left }) => left))
  const listed = names.join(', ')
  return more > 0
    ? translate('fork.automationsLeft.namesMore', '{{names}} and {{more}} more', {
        names: listed,
        more
      })
    : listed
}

/** The person chose to pause; `removed` narrows it to the workspaces that really went. */
export async function pauseLeft(
  found: readonly AutomationsLeftOnHost[],
  removed?: readonly string[]
): Promise<void> {
  const failed: AutomationLeft[] = []
  for (const { target, by, left } of found) {
    const gone =
      removed && 'workspaceIds' in by
        ? { workspaceIds: by.workspaceIds.filter((id) => removed.includes(id)) }
        : by
    const calls = {
      list: () => listOn(target),
      update: (params: RpcSendParams<'automation.update'>) =>
        callRuntimeRpc(target, 'automation.update', params, { timeoutMs: 15_000 })
    }
    failed.push(...(await pauseAutomationsLeft(calls, left, gone).catch(() => left)))
  }
  if (failed.length > 0) {
    toast.error(
      translate('fork.automationsLeft.pauseFailed', 'Could not pause every automation.'),
      {
        description: automationLeftNames(failed).names.join(', ')
      }
    )
  }
}

function tell(title: string, found: readonly AutomationsLeftOnHost[]): void {
  if (found.length === 0) {
    return
  }
  toast(title, {
    description: automationsLeftLine(found),
    duration: 15_000,
    action: {
      label: translate('fork.automationsLeft.pause', 'Pause'),
      onClick: () => void pauseLeft(found)
    }
  })
}

/** After a removal that asked nothing: names what still points at the workspaces. */
export async function forkTellAutomationsLeftByWorkspaces(
  workspaces: readonly LeavingWorkspace[]
): Promise<void> {
  if (workspaces.length > 0) {
    tell(
      translate(
        'fork.automationsLeft.workspaceToast',
        'Automations still point at the removed workspace'
      ),
      await readAutomationsLeftByWorkspaces(workspaces)
    )
  }
}

/** After a chat is marked as done: names the repeating automations it made or that run in it. */
export async function forkTellAutomationsLeftByChat(
  chat: string | null,
  hostId: ExecutionHostId
): Promise<void> {
  const target = chat ? ipcOrRuntimeTargetForHostId(hostId) : null
  if (chat && target) {
    tell(
      translate('fork.automationsLeft.chatToast', "This thread's automations keep running"),
      await readOnHost(target, { chat })
    )
  }
}
