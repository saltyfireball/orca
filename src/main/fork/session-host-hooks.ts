// Fork hooks for StructuredAgentSessionHost (FORK.md "Chat survive adopt hooks"). That upstream
// file sits at max-lines, so its startup recovery import comes through here with the fork's tab
// recovery hook: one import line, no added lines.
export { createStartupRecovery } from '../native-chat/agent-session-wire/recovery/structured-agent-session-restart-reconcile'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { forkChatSurviveRecover } from './chat-survive/chat-survive-adopt'

/** The host's startup recovery: a chat whose broker recovery adopted is started at once to
 *  reattach it (SLRM-1394). One line in the host since v1.4.313 (it reads the host's own parts by
 *  name, type-checked). */
export const forkRecoverStartup =
  (host: StructuredAgentSessionHost) =>
  (ids: readonly string[]): ReturnType<typeof forkChatSurviveRecover> =>
    forkChatSurviveRecover(host['startup'].recover(ids), ids, host['attachContext'])
