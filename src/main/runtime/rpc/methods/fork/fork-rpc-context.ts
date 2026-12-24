// Fork fields of RpcContext. core.ts sits at max-lines, so RpcContext is `ForkRpcContext & {...}`
// and this module rides on its caller scope import.
export type { RpcCallerScope } from '../../callers/rpc-caller-scope'

export type ForkRpcContext = {
  // Fork (BAD-1731): the local socket's CLI process id (null: none sent); undefined elsewhere.
  forkSocketCallerPid?: number | null
  // Fork (BAD-1761): the process the local socket's kernel names as its peer; undefined elsewhere.
  forkSocketPeerPid?: () => Promise<number | null>
  // Fork (BAD-2107): the spawn token the local socket's CLI sent (BAD-1132); null when it sent none.
  forkCallerSpawnToken?: string | null
}
