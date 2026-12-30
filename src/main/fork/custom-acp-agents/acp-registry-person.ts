// FORK.md "Custom ACP agents" (v1.4.328): upstream's acpRegistry.install downloads an agent's program
// onto this host, acpRegistry.probe runs any command it is given, and removeRuntime deletes a download
// saved agents run. No orca command calls them (Settings does), so the orca CLI calling one is an
// agent speaking the RPC by hand: it waits for a person, as a save does (BAD-2053).
import { forkHoldByHandMethods, type ByHandHold } from '../pairing-person/rpc-by-hand-person'
import { forkShownCommand, forkShownWord } from './custom-acp-save-person'

type Params = {
  registryId?: unknown
  distribution?: unknown
  command?: unknown
  args?: unknown
  env?: unknown
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each field is read as unknown.
const read = (raw: unknown): Params => (raw ?? {}) as Params
const word = (value: unknown): string => forkShownWord(typeof value === 'string' ? value : '')
/** The variables a call sets, by name: never a value. */
const setsEnv = ({ env }: Params): string => {
  const names = env && typeof env === 'object' ? Object.keys(env) : []
  return names.length > 0 ? `\nSets env: ${names.map(forkShownWord).join(', ')}` : ''
}

export const FORK_ACP_REGISTRY_HELD: Readonly<Record<string, ByHandHold>> = {
  'acpRegistry.install': {
    action: 'custom-acp-agent',
    detail: (raw) => {
      const params = read(raw)
      return `Install ${word(params.registryId)} (${word(params.distribution)}) from the ACP registry on this host.${setsEnv(params)}`
    }
  },
  'acpRegistry.probe': {
    action: 'custom-acp-agent',
    detail: (raw) => {
      const params = read(raw)
      const args = Array.isArray(params.args) ? params.args.map(String) : []
      const command = typeof params.command === 'string' ? params.command : ''
      return `Run on this host, to see whether it is an ACP agent: ${forkShownCommand(command, args)}${setsEnv(params)}`
    }
  },
  'acpRegistry.removeRuntime': {
    action: 'custom-acp-agent',
    detail: (raw) =>
      `Delete the installed program of ${word(read(raw).registryId)} (ACP registry) from this host.`
  }
}

/** Hook in acp-registry-methods.ts; acpRegistry.list only reads the public catalog. */
export function forkHoldAcpRegistryMethods<M extends readonly object[]>(methods: M): M[number][] {
  return forkHoldByHandMethods(methods, 'acpRegistry', FORK_ACP_REGISTRY_HELD)
}
