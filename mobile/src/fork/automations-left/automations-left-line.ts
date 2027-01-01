// BAD-2329, BAD-2364 (FORK.md): the phone's delete question names the automations still pointing at the
// workspace, and Mark as done those the chat leaves running.
import * as z from 'zod'
import {
  automationLeftNames,
  automationsLeftBy,
  type AutomationLeft
} from '#shared/fork/automations-left'
import { salvagingArray } from '#shared/validation/zod-salvage'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { defineHostQuery, useHostQuery } from '../../query/host-query'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Translate } from '../../i18n/mobile-i18n'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'

const automationsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'automation.left-by-workspace',
    method: 'automation.list',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'automations',
      z.looseObject({
        automations: salvagingArray(
          z.looseObject({
            id: z.string(),
            name: z.string(),
            enabled: z.boolean(),
            once: z.unknown().optional(),
            workspaceMode: z.enum(['existing', 'new_per_run']),
            workspaceId: z.string().nullable(),
            // Absent from an older host, and in a shape this phone may not know from a newer one.
            forkMaker: z
              .looseObject({ kind: z.string(), session: z.string().optional() })
              .optional()
              .catch(undefined),
            bot: z
              .looseObject({ chat: z.looseObject({ sessionId: z.string() }).optional() })
              .optional()
              .catch(undefined)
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

// The message with Undo must not wait longer than this for a slow computer.
const READ_LIMIT_MS = 1_500

/** Starts the read; the returned call gives up on it after a moment. Never rejects. */
export function readChatAutomationsLeft(
  client: RpcClient | undefined,
  executionHost: ExecutionHostId | undefined,
  chat: string | undefined
): () => Promise<AutomationLeft[]> {
  if (!client || !chat) {
    return async () => []
  }
  const read = (async () => {
    const target = executionHost ? scopeRpcClientToExecutionHost(client, executionHost) : client
    const reply = automationsRead.interpret(await automationsRead.request(target, {}))
    return reply.accepted ? automationsLeftBy(reply.value, { chat }) : []
  })().catch((): AutomationLeft[] => [])
  return () => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<AutomationLeft[]>((resolve) => {
      timer = setTimeout(() => resolve([]), READ_LIMIT_MS)
    })
    return Promise.race([read, late]).finally(() => clearTimeout(timer))
  }
}

/** `message`, and under it the automations that keep running, if any. */
export function withAutomationsLeft(
  message: string,
  left: readonly AutomationLeft[],
  t: Translate
): string {
  if (left.length === 0) {
    return message
  }
  const { names, more } = automationLeftNames(left)
  const listed = names.join(', ')
  const line =
    more > 0
      ? t(
          'fork.automationsLeft.chatKeepsMore',
          "This thread's automations keep running: {{names}} and {{more}} more",
          { names: listed, more }
        )
      : t('fork.automationsLeft.chatKeeps', "This thread's automations keep running: {{names}}", {
          names: listed
        })
  return `${message}\n${line}`
}
