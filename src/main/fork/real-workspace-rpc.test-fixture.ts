// A real Git checkout behind the real runtime and RPC dispatcher, in its own temporary folder.
import { mkdir, mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { mergeWorktreeMetaForWrite } from '../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import {
  partialRuntimeStore,
  type PartialRuntimeStore
} from '../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import type { RpcDispatchStreamingOptions } from '../runtime/rpc/dispatch/dispatcher-stream-options'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../runtime/rpc/methods/eager-rpc-method-registry'

export async function fixtureGit(cwd: string, ...args: string[]): Promise<string> {
  const identity = ['-c', 'user.name=Orca', '-c', 'user.email=test@example.invalid']
  const quiet = ['-c', 'protocol.file.allow=always', '-c', 'commit.gpgsign=false']
  const result = await runProcess({ program: 'git', args: [...identity, ...quiet, ...args], cwd })
  if (result.code !== 0) {
    throw new Error(result.stderr)
  }
  return result.stdout
}

export type RealWorkspaceRpc = {
  scratch: string
  checkout: string
  call(
    method: string,
    params: Record<string, unknown>,
    options?: RpcDispatchStreamingOptions
  ): Promise<{ result: unknown } | { error: string }>
  dispose(): Promise<void>
}

export async function createRealWorkspaceRpc(
  storeExtras: PartialRuntimeStore = {}
): Promise<RealWorkspaceRpc> {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-real-workspace-')))
  const checkout = join(scratch, 'checkout')
  await mkdir(checkout)
  await fixtureGit(checkout, 'init', '-q', '-b', 'main')
  await fixtureGit(checkout, 'commit', '-q', '--allow-empty', '-m', 'seed')
  const repo = { id: 'owner', path: checkout, displayName: 'repo', badgeColor: '', addedAt: 1 }
  const store = partialRuntimeStore({
    getProjects: () => [],
    getProjectGroups: () => [],
    getFolderWorkspaces: () => [],
    getRepos: () => [repo],
    getRepo: (id) => (id === repo.id ? repo : undefined),
    setWorktreeMeta: (_target, meta) => mergeWorktreeMetaForWrite(undefined, meta),
    ...storeExtras
  })
  const runtime = new OrcaRuntimeService(store)
  const dispatcher = new RpcDispatcher({ runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
  return {
    scratch,
    checkout,
    async call(method, params, options) {
      const response = await dispatcher.dispatch(
        {
          id: 'r1',
          authToken: '',
          method,
          params: { worktree: `id:${repo.id}::${checkout}`, ...params }
        },
        options
      )
      return response.ok ? { result: response.result } : { error: response.error.message }
    },
    dispose: () => removeTree(scratch)
  }
}
