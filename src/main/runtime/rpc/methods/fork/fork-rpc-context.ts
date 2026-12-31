// Fork fields of RpcContext. core.ts sits at max-lines, so RpcContext is `ForkRpcContext & {...}`
// and this module rides on its caller scope import.
export type { RpcCallerScope } from '../../callers/rpc-caller-scope'

import type { ForkBrowserChatWord } from '#shared/fork/browser-chat-word'

/** Fork fields of RpcRequest, for the same reason. */
export type ForkRpcRequest = {
  // Fork (BAD-2285): untrusted wire input; another host's word on the chat a browser call is from.
  forkBrowserChat?: unknown
}

export type ForkRpcContext = {
  // Fork (BAD-1731): the local socket's CLI process id (null: none sent); undefined elsewhere.
  forkSocketCallerPid?: number | null
  // Fork (BAD-1761): the process the local socket's kernel names as its peer; undefined elsewhere.
  forkSocketPeerPid?: () => Promise<number | null>
  // Fork (BAD-2107): the spawn token the local socket's CLI sent (BAD-1132); null when it sent none.
  forkCallerSpawnToken?: string | null
  // Fork (BAD-2191): aborts when the caller's connection closes, for every method (`signal` is only
  // for those upstream stops); a person's question asked for the caller ends with it.
  forkCallerGone?: AbortSignal
  // Fork (BAD-2240): the caller's TCP port when its connection comes from this computer itself.
  forkSameComputerPort?: number
  // Fork (BAD-2285): this host's word on the calling chat, for the desktop its browser call goes to.
  forkBrowserChat?: () => Promise<ForkBrowserChatWord>
}
