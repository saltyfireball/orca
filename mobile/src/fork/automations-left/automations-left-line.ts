// BAD-2329 (FORK.md): the phone's delete question names the automations still pointing at the workspace.
import * as z from 'zod'
import { automationLeftNames, automationsLeftBy } from '#shared/fork/automations-left'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { defineHostQuery, useHostQuery } from '../../query/host-query'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

const automationsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'automation.left-by-workspace',
    method: 'automation.list',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'automations',
      z.looseObject({
        automations: z.array(
          z.looseObject({
            id: z.string(),
            name: z.string(),
            enabled: z.boolean(),
            once: z.unknown().optional(),
            workspaceMode: z.enum(['existing', 'new_per_run']),
            workspaceId: z.string().nullable()
          })
        )
      })
    )
  })
)

const automationsLeftQuery = defineHostQuery({
  family: 'fork.automationsLeft',
  staleTime: 0,
  fetch: async (client: RpcClient, target) => {
    const reply = automationsRead.interpret(await automationsRead.request(client, {}))
    return reply.accepted
      ? automationsLeftBy(reply.value, { workspaceIds: [target.worktree ?? ''] })
      : []
  }
})

/** Null until the host answered, when none is left, or when it cannot say. */
export function useAutomationsLeftLine(row: {
  hostId: string
  client: RpcClient | null
  routeHost: ExecutionHostId | undefined
  workspaceId: string
}): string | null {
  const t = useMobileTranslation()
  const { data: left = [] } = useHostQuery(
    automationsLeftQuery,
    { hostId: row.hostId, client: row.client },
    { exec: row.routeHost ?? LOCAL_EXECUTION_HOST_ID, worktree: row.workspaceId },
    {}
  )
  if (left.length === 0) {
    return null
  }
  const { names, more } = automationLeftNames(left)
  const listed = names.join(', ')
  return more > 0
    ? t(
        'fork.automationsLeft.pointHereMore',
        'Still used by automations: {{names}} and {{more}} more',
        { names: listed, more }
      )
    : t('fork.automationsLeft.pointHere', 'Still used by automations: {{names}}', {
        names: listed
      })
}
