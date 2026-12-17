// BAD-1923 (FORK.md "A plugin's calls do not count as a person's"): upstream dispatches a plugin's
// runtime calls in process as the orca CLI (plugin-runtime-rpc.ts) with no process id, which the
// person gate read as a person, so an approved plugin could change owner-held settings, open
// unmarked panes and create workspaces that ran an untrusted repository's hooks. A call that carries
// the plugin it acts for is now read as that plugin, the way an agent's shell is, unless it carries
// the one-time proof Orca sets for a person's own press or click in the plugin's frame.
import type { RpcContext } from '../../runtime/rpc/core'
import type { PluginHostCallScope } from '../../plugins/workers/host-api/plugin-host-call-scope'
import { forkRunAsPaneStarter } from '../pairing-person/pane-starter-context'

const MAX_NAME = 80

/** The plugin behind a call, in words; null for a person's own press in its frame; undefined
 *  when no plugin made the call. */
export function forkPluginCaller(ctx: Pick<RpcContext, 'plugin'>): string | null | undefined {
  const plugin = ctx.plugin
  if (!plugin) {
    return undefined
  }
  if (plugin.forkPersonPress === true) {
    return null
  }
  return `plugin ${plugin.name.slice(0, MAX_NAME)} (${plugin.key.slice(0, MAX_NAME)})`
}

/** The scope's one-time proof: true for the first runtime call a person's press made, then false. */
export function forkPersonPressOnce(press: true | undefined): (() => boolean) | undefined {
  if (press !== true) {
    return undefined
  }
  let left = true
  return () => {
    const taken = left
    left = false
    return taken
  }
}

/** What a plugin's runtime call adds to its `plugin` provenance: the proof, once. */
export function forkPluginPersonPress(take: (() => boolean) | undefined): {
  forkPersonPress?: true
} {
  return take?.() === true ? { forkPersonPress: true } : {}
}

/** Runs a plugin's own write to a pane, which reaches the runtime's writer outside any RPC call
 *  (terminal.sendText), with the plugin as the caller the writer judges: a line it submits marks
 *  the pane as the plugin's, as its runtime calls do; a person's press in its frame clears it. */
export function forkRunAsPluginTypist<T>(
  pluginId: string,
  scope: Pick<PluginHostCallScope, 'pluginName' | 'forkTakePersonPress'>,
  run: () => T
): T {
  const by = forkPluginCaller({
    plugin: {
      key: pluginId,
      name: scope.pluginName ?? pluginId,
      ...forkPluginPersonPress(scope.forkTakePersonPress)
    }
  })
  return forkRunAsPaneStarter(async () => by ?? null, run)
}
