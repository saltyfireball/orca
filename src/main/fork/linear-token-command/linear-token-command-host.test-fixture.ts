// Linear from a token command (BAD-1387 follow-up): a test server for fork.linearTokenCommand.*: the
// real RPC dispatcher on a test runtime with a real settings store in testState.dir. Callers mock
// electron and the telemetry client, set testState.dir and mark the host headless first.
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { FORK_LINEAR_TOKEN_COMMAND_METHODS } from '../../runtime/rpc/methods/fork/fork-linear-token-command'
import { FORK_SETTINGS_METHODS } from '../../runtime/rpc/methods/fork/fork-settings'
import { forkMarkHeadlessSettingsHost } from '../settings-cli/settings-cli-headless'
import {
  forgetLinearTokenCommandKey,
  installForkLinearTokenCommandSource
} from './linear-token-command-source'

/** `paired`: a window paired to the server. `paired-cli`: the `orca` CLI of a paired computer
 *  (`--environment`). `local`: the server's own `orca` CLI and its agents. */
export type LinearTokenCommandTestCaller = 'paired' | 'paired-cli' | 'local'

export type LinearTokenCommandTestServer = {
  call: (as: LinearTokenCommandTestCaller, method: string, params?: unknown) => Promise<unknown>
  savedCommand: () => string
}

export function createLinearTokenCommandTestServer(): LinearTokenCommandTestServer {
  const store = createStore()
  installForkLinearTokenCommandSource(() => store.getSettings())
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
  const runtime = new OrcaRuntimeService(store as never)
  const methods = [...FORK_LINEAR_TOKEN_COMMAND_METHODS, ...FORK_SETTINGS_METHODS]
  const dispatchers = {
    paired: new RpcDispatcher({
      runtime,
      methods,
      callerScope: { kind: 'runtime-paired', grants: [] }
    }),
    // Unstamped calls, as a local CLI's arrive.
    local: new RpcDispatcher({ runtime, methods })
  }
  // The transport identity a paired window, and a paired computer's CLI, arrive with.
  const transport = {
    paired: { caller: { kind: 'paired-device', deviceId: 'device-1' } },
    'paired-cli': { caller: { kind: 'paired-device', deviceId: 'device-1', agent: true } },
    local: undefined
  } as const
  let id = 0
  return {
    call: async (as, method, params) => {
      const reply = await dispatchers[as === 'local' ? 'local' : 'paired'].dispatch(
        { id: `req-${++id}`, authToken: 'tok', method, params },
        transport[as]
      )
      if (!reply.ok) {
        throw new Error(reply.error.message)
      }
      return reply.result
    },
    savedCommand: () => store.getSettings().forkLinearTokenCommand ?? ''
  }
}

/**
 * For a test outside the main process folders, which loads this module at run time: a headless
 * server whose store lives in `dir`, and a close that undoes it. Electron's app.getPath must answer
 * `dir`.
 */
export function openLinearTokenCommandTestServer(
  dir: string
): LinearTokenCommandTestServer & { close: () => Promise<void> } {
  testState.dir = dir
  forkMarkHeadlessSettingsHost(true)
  forgetLinearTokenCommandKey()
  return {
    ...createLinearTokenCommandTestServer(),
    close: async () => {
      forkMarkHeadlessSettingsHost(false)
      await closeTestStores()
    }
  }
}
