// BAD-2220 (FORK.md "A teammate can't connect Telegram or Lark"): whoever connects or claims a bot's
// Telegram bot or Lark app counts there as the bot's owner, who approves its tool requests and answers
// the forms only the owner may. So a teammate's setup calls are refused; the owner's, his view of a
// teammate's workspace included, go as before.
// Keep electron out of this file: orcad loads it.
import { FORK_OWNER_CONNECTS_CHAT_APPS } from '#shared/fork/teammate-chat-app-setup'
import { actingShareScopeOf } from '../../bots/team-share/teammate-view-caller'
import type { RpcContext } from '../../runtime/rpc/core'

/** Each step from the first call to the claimed link, the codes that claim one included. */
export const FORK_OWNER_ONLY_SETUP: ReadonlySet<string> = new Set([
  'bots.telegram.startPairing',
  'bots.telegram.pollPairing',
  'bots.telegram.cancelPairing',
  'bots.telegram.clearWebhookAndConnect',
  'bots.telegram.connectToken',
  'bots.telegram.claimState',
  'bots.lark.startQr',
  'bots.lark.pollQr',
  'bots.lark.cancelQr',
  'bots.lark.connectManual',
  'bots.lark.completePairing',
  // v1.4.328: a plugin's chat app is claimed the same way (behind upstream's hidden switch).
  'bots.plugin.connect',
  'bots.plugin.claimState'
])

/** Hook in telegram-bot-person.ts and connector-setup-person.ts, outside their question: a refused
 *  teammate asks no person. */
export function forkRefuseTeammateSetup<T extends object>(methods: readonly T[]): T[] {
  return methods.map((method) => {
    if (!('name' in method) || !FORK_OWNER_ONLY_SETUP.has(String(method.name))) {
      return method
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every setup method is a one-shot handler.
    const run = (method as unknown as { handler: (params: unknown, ctx: RpcContext) => unknown })
      .handler
    const handler = (params: unknown, ctx: RpcContext): unknown =>
      actingShareScopeOf(ctx.callerScope)
        ? Promise.resolve({ ok: false, error: FORK_OWNER_CONNECTS_CHAT_APPS })
        : run(params, ctx)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every setup method answers { ok: false, error } too.
    return { ...method, handler } as unknown as T
  })
}
