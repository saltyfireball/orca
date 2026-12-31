// BAD-2285: the word this host gives for its own chat when a browser command leaves it, and the one
// another host gave for the chat whose command arrives here.
import { ForkBrowserChatWord } from '#shared/fork/browser-chat-word'
import { forkPersonAskReason } from '#shared/fork/pairing-person-ask-text'
import {
  remoteCliBrowserScopeController,
  remoteCliBrowserScopeForkChat,
  remoteCliBrowserScopeWorkspaceId
} from '../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import type { RpcContext } from '../../runtime/rpc/core'
import { forkAskerLabel } from '../pairing-person/person-ask-names'
import type { BrowserCallAsker } from './browser-call-asker'
import { forkBrowserAskerUnattended } from './browser-asker-unattended'

export async function forkBrowserChatWordOf(asker: BrowserCallAsker): Promise<ForkBrowserChatWord> {
  const { ctx, owner, evidence, fullAccess } = asker
  return {
    owner,
    name: await forkAskerLabel(ctx, evidence),
    fullAccess,
    unattended: !fullAccess && (await forkBrowserAskerUnattended(asker))
  }
}

/** The chat another host names; null when it sent no word, as an older one does. */
export function forkStatedBrowserAsker(ctx: RpcContext, sent: unknown): BrowserCallAsker | null {
  const workspaceId = remoteCliBrowserScopeWorkspaceId()
  const word = ForkBrowserChatWord.safeParse(
    workspaceId === undefined ? sent : remoteCliBrowserScopeForkChat()
  ).data
  if (!word) {
    return null
  }
  const controller = remoteCliBrowserScopeController()
  const from = controller ? `ssh ${controller.targetId}` : `computer ${ctx.pairedDeviceId ?? ''}`
  const where = controller
    ? `on SSH host ${forkPersonAskReason(controller.hostLabel) ?? controller.targetId}`
    : 'on a paired computer'
  return {
    ctx,
    owner: word.owner === null ? null : `${from} ${word.owner}`,
    ...(workspaceId === undefined ? {} : { workspaceId }),
    evidence: {
      transportAgent: `${forkPersonAskReason(word.name ?? undefined) ?? 'an agent'}, ${where}`
    },
    fullAccess: word.fullAccess,
    statedUnattended: word.unattended
  }
}
