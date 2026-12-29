// Token usage (FORK.md, BAD-1367): fork.tokenUsage.machine answers for this machine (its paired
// desktops call it); fork.tokenUsage.report adds up this machine and its paired servers for
// `orca usage tokens`. Both carry counts and Orca's own names only, never message text.
import { join } from 'node:path'
import { defineMethod, type RpcContext } from '../../core'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { listEnvironments } from '../../../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  ForkTokenUsageMachineParams,
  ForkTokenUsageReportParams,
  type ForkTokenUsageMachineReply,
  type ForkTokenUsageReport
} from '../../../../../shared/fork/token-usage'
import {
  readForkTokenUsageMachine,
  readForkTokenUsageReport,
  type TokenUsageDeps
} from '../../../../fork/token-usage/token-usage-service'
import {
  TOKEN_USAGE_CACHE_FILE_NAME,
  tokenUsageFacts,
  tokenUsageRoots
} from '../../../../fork/token-usage/token-usage-facts'
import { sharedTokenUsageClient } from '../../../../fork/token-usage/token-usage-client'
import { boundedForkPairedCall } from '../../../../fork/paired-server-call/paired-server-call'
import { getCanonicalUserDataPath } from '../../../../persistence/loading-store/user-data-path'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { claudeProfileTranscriptDirs } from '../../../../claude-usage/transcript-file-discovery'
import { botsRootFolder } from '../../../../bots/workspaces/bot-home'

function bots(ctx: RpcContext) {
  try {
    return ctx.runtime.parts.host.requireStore().getBots?.() ?? []
  } catch {
    // A host without a store (or bots) has no bot homes.
    return []
  }
}

function deps(ctx: RpcContext): TokenUsageDeps {
  const userDataPath = getCanonicalUserDataPath()
  return {
    scan: (body) => sharedTokenUsageClient().scan(body),
    lastScanError: () => sharedTokenUsageClient().lastError(),
    facts: () =>
      tokenUsageFacts({
        bots: bots(ctx),
        records: getStructuredAgentSessionHost()?.deps.store.listRecords() ?? [],
        userDataPath,
        botsRoot: botsRootFolder()
      }),
    roots: () => tokenUsageRoots(claudeProfileTranscriptDirs()),
    cacheFile: join(userDataPath, TOKEN_USAGE_CACHE_FILE_NAME),
    listEnvironments: () => listEnvironments(getAppEnvironment().getPath('userData')),
    // Bounded by its own deadline: a server stuck connecting is not waited on (SLRM-2447).
    callEnvironment: boundedForkPairedCall((environmentId, method, params, timeoutMs) =>
      ctx.runtime.parts.orchestration.callOrchestrationWorkerServer(
        environmentId,
        method,
        params,
        timeoutMs
      )
    )
  }
}

export const FORK_TOKEN_USAGE_METHODS = [
  defineMethod({
    name: 'fork.tokenUsage.machine',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkTokenUsageMachineParams,
    handler: (params, ctx): Promise<ForkTokenUsageMachineReply> =>
      readForkTokenUsageMachine(deps(ctx), params)
  }),
  defineMethod({
    name: 'fork.tokenUsage.report',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkTokenUsageReportParams,
    handler: (params, ctx): Promise<ForkTokenUsageReport> =>
      readForkTokenUsageReport(deps(ctx), params)
  })
] as const
