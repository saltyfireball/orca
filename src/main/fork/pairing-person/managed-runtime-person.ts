// BAD-1827 (FORK.md "Owner-only actions"): upstream's managedRuntime.install and remove download or
// delete Orca's own copy of an agent CLI or its chat server on this host, which later sessions of that
// agent run, and a remove stops the agent's running chats first. Beside agentCliUpdate.run (BAD-1788)
// they asked no one. No orca command calls them (Settings does, over IPC or a paired window's
// pairing), so the orca CLI calling one is an agent speaking the RPC by hand: it waits for a person
// in the app, and a host with no window refuses. subscribe only reads, and cancel only stops a run.
import { forkHoldByHandMethods, type ByHandHold } from './rpc-by-hand-person'

// managed-runtime-install.ts sits at max-lines, so upstream's Windows discovery PATH reader (v1.4.317)
// reaches it through this module's import line.
export { readWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'

const agentOf = (raw: unknown): string => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agent is read as unknown.
  const agent = ((raw ?? {}) as { agent?: unknown }).agent
  return typeof agent === 'string' ? agent.slice(0, 64) : 'an agent'
}

/** What each held method does, in the question. */
export const FORK_MANAGED_RUNTIME_HELD: Readonly<Record<string, ByHandHold>> = {
  'managedRuntime.install': {
    action: 'managed-runtime',
    detail: (raw) => `Install Orca's own copy of ${agentOf(raw)} on this host.`
  },
  'managedRuntime.remove': {
    action: 'managed-runtime',
    detail: (raw) =>
      `Remove Orca's own copy of ${agentOf(raw)} from this host, stopping its running chats first.`
  }
}

/** Hook in managed-runtime-install.ts: install and remove ask a person first when the orca CLI calls. */
export function forkHoldManagedRuntimeMethods<M extends readonly object[]>(
  methods: M
): M[number][] {
  return forkHoldByHandMethods(methods, 'managedRuntime', FORK_MANAGED_RUNTIME_HELD)
}
