// Fork hooks for worker-start-method.ts, kept here so the upstream file stays within its line
// budget: one namespace import there replaces upstream's startLocalWorker and prepareCodeWorkTip imports.
import { startLocalWorker as upstreamStartLocalWorker } from '../../runtime/rpc/methods/orchestration/worker/start/local-worker-start'
import { receivingSidePermission } from '../../runtime/rpc/methods/orchestration/worker/start/worker-chat-permission'
import { BOT_ITEMS_WRITE_METHODS } from '../../runtime/rpc/methods/bots/items/write-methods'
import { BOT_ITEM_ORIGIN_PREFIX } from '../../runtime/rpc/methods/bots/items/worker-origin'
import { forkTaskProfileStart } from '../agent-profiles/agent-profile-task-launch'
import { runWithinStarterPermission } from '../starter-permission/starter-permission-scope'

export { prepareCodeWorkTip } from '../../runtime/rpc/methods/orchestration/worker/start/worker-code-work-tip'
// Fork (BAD-2321): a Run at its spend cap starts no more workers.
export { forkRefuseWorkerOverRunCap } from '../agent-guards/run-cap-worker-start'

type LocalWorkerStartArgs = Parameters<typeof upstreamStartLocalWorker>[0]

/**
 * Fork (BAD-1568): a start that came from a paired requester's chat keeps that requester's own
 * permission decision, held to this host's Settings, instead of the local snapshot.
 */
export function startLocalWorker(
  args: LocalWorkerStartArgs
): ReturnType<typeof upstreamStartLocalWorker> {
  const parentPermission = receivingSidePermission(
    args.callerSession,
    Boolean(args.chatLineage),
    args.parentPermission,
    {
      carried: args.params.forkCoordinatorPermission,
      agent: args.params.agent,
      settings: () => args.runtime.parts.host.requireStore().getSettings()
    }
  )
  // Fork (BAD-2195): a worker in a terminal starts no wider than this chat either.
  return runWithinStarterPermission(
    parentPermission?.mode,
    () => args.runtime.parts.host.requireStore().getSettings(),
    () => upstreamStartLocalWorker({ ...args, parentPermission })
  )
}

type LinkMethod = (typeof BOT_ITEMS_WRITE_METHODS)[number]

/**
 * Fork (BAD-1111, FORK.md "An item closes its card"): `worker-start --item <n> --card KEY` links the
 * card to the item too, as `bot item link <n> KEY` would. A card that can't be linked leaves the
 * worker running and says so in the receipt's warning.
 */
export function forkItemCardStart<
  P extends { origin?: string; forkCard?: string; on?: string },
  C extends Parameters<LinkMethod['handler']>[1],
  F,
  R
>(start: (params: P, ctx: C, followUp?: F) => Promise<R>) {
  return async (params: P, ctx: C, followUp?: F): Promise<R> => {
    const started = await start(params, ctx, followUp)
    const item = params.origin?.startsWith(BOT_ITEM_ORIGIN_PREFIX)
      ? params.origin.slice(BOT_ITEM_ORIGIN_PREFIX.length)
      : null
    if (!item || !params.forkCard || params.on || !started || typeof started !== 'object') {
      return started
    }
    const link = BOT_ITEMS_WRITE_METHODS.find((method) => method.name === 'bots.items.link')
    try {
      await link?.handler({ item, refs: [params.forkCard] }, ctx)
      return { ...started, linkedCard: params.forkCard }
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      const prior =
        'warning' in started && typeof started.warning === 'string' ? started.warning : ''
      const warning = `Card ${params.forkCard} was not linked to item ${item}: ${why}`
      return { ...started, warning: prior ? `${prior} ${warning}` : warning }
    }
  }
}

/** The handler's wrap of startWorker: FORK.md "Agent profiles" (BAD-741), then the item's card (BAD-1111). */
export function forkStartWorker<
  P extends Parameters<ReturnType<typeof forkTaskProfileStart>>[0] & { forkCard?: string },
  C extends Parameters<LinkMethod['handler']>[1],
  F extends { of: string },
  R
>(start: (params: P, ctx: C, followUp?: F) => Promise<R>) {
  return forkItemCardStart(forkTaskProfileStart(start))
}
