// BAD-2218 (FORK.md "Removing a teammate ends the chat links they made"): a link names who made it, and
// one made by an account the bot is no longer shared with is disconnected. The saved record is the
// list of what is still owed, so a failed one is tried again, after a restart too. A link with no
// maker is left alone: the owner's dialog names it.
// Keep electron out of this file: orcad loads it.
import { botLarkApps, botTelegramBots, type Bot } from '#shared/bot-types'
import { forkMadeLinks, type ForkMadeLink } from '#shared/fork/bot-link-maker'
import type { BotEdit } from '../../bots/core/bot-controller-store'
import { actingShareScopeOf } from '../../bots/team-share/teammate-view-caller'
import type { RpcContext } from '../../runtime/rpc/core'
import type { ForkRuntimeParts } from '../runtime-parts'

type LinkRuntime = ForkRuntimeParts<{
  bots: 'records' | 'telegramHost' | 'telegramHostLifecycle' | 'larkHost' | 'larkHostLifecycle'
}>

const WAITS = { startMs: 30_000, retryMs: 60_000, lastRetryMs: 30 * 60_000 }

/** Hook on the edits setup makes: a new link, or one with a new owner there, is this caller's. */
export function forkStampLinkMaker(ctx: Pick<RpcContext, 'callerScope'>, edit: BotEdit): BotEdit {
  const teammate = actingShareScopeOf(ctx.callerScope)
  const madeBy = teammate ? { accountId: teammate.accountId } : ('owner' as const)
  return (saved) => {
    const updates = typeof edit === 'function' ? edit(saved) : edit
    if (!updates) {
      return updates
    }
    const { telegramBots, larkApps } = updates
    return {
      ...updates,
      ...(telegramBots && {
        telegramBots: telegramBots.map((link) => {
          const was = botTelegramBots(saved).find((e) => e.telegramBotId === link.telegramBotId)
          return was && was.ownerTelegramUserId === link.ownerTelegramUserId
            ? link
            : { ...link, madeBy }
        })
      }),
      ...(larkApps && {
        larkApps: larkApps.map((link) => {
          const was = botLarkApps(saved).find((e) => e.appId === link.appId)
          return was && was.ownerOpenId === link.ownerOpenId ? link : { ...link, madeBy }
        })
      })
    }
  }
}

const linksOfRemoved = (bot: Bot): ForkMadeLink[] =>
  forkMadeLinks(bot).filter(
    ({ madeBy }) =>
      typeof madeBy === 'object' &&
      !bot.shares?.some((s) => s.kind === 'account' && s.accountId === madeBy.accountId)
  )

type Lifecycle<T> = {
  ensureStarted: () => Promise<{ status: 'ready'; host: T } | { status: string }>
} | null

async function started<T>(host: T | null, lifecycle: Lifecycle<T>): Promise<T> {
  const result = host ? { status: 'ready', host } : await lifecycle?.ensureStarted()
  if (result && 'host' in result) {
    return result.host
  }
  throw new Error(`not running (${result?.status ?? 'off'})`)
}

async function endLink(runtime: LinkRuntime, botId: string, link: ForkMadeLink): Promise<void> {
  if (link.source === 'telegram') {
    const host = await started(
      runtime.parts.bots.telegramHost,
      runtime.parts.bots.telegramHostLifecycle
    )
    const { disconnectTelegramBot } = await import('../../telegram/telegram-setup-service')
    await disconnectTelegramBot(
      host,
      (id, edit) => runtime.parts.bots.records.update(id, edit),
      botId,
      link.id,
      () => {}
    )
    return
  }
  const host = await started(runtime.parts.bots.larkHost, runtime.parts.bots.larkHostLifecycle)
  const credential = await host.credentialStore.getApp(link.id)
  // Set up again on another bot, it works there; only the old link here goes.
  if (!credential || credential.botId === botId) {
    host.router.clearPairingCode(link.id)
    await host.disconnectApp(link.id, { deleteCredentials: true })
  }
  await runtime.parts.bots.records.update(botId, (saved) => ({
    larkApps: botLarkApps(saved).filter((entry) => entry.appId !== link.id),
    members: saved.members.filter((m) => !(m.source === 'lark' && m.workspaceId === link.id))
  }))
}

/** Ends every link a removed teammate made; the ones that would not end, by bot and name. */
async function endLinks(runtime: LinkRuntime): Promise<{ botId: string; name: string }[]> {
  const left: { botId: string; name: string }[] = []
  for (const bot of runtime.parts.bots.records.list()) {
    for (const link of linksOfRemoved(bot)) {
      try {
        await endLink(runtime, bot.id, link)
        console.info('[bots] disconnected a link a removed teammate made', {
          botId: bot.id,
          source: link.source
        })
      } catch (error) {
        console.warn('[bots] could not disconnect a link a removed teammate made; trying again', {
          botId: bot.id,
          source: link.source,
          reason: error instanceof Error ? error.name : 'unknown'
        })
        left.push({ botId: bot.id, name: link.name })
      }
    }
  }
  return left
}

type Sweep = () => ReturnType<typeof endLinks>
const sweeps = new WeakMap<object, Sweep>()

/** Runs the host's disconnects, one pass at a time, and again later while any is left. */
export function forkStartRemovedLinkSweep(runtime: LinkRuntime, waits = WAITS): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let { retryMs } = waits
  let last: ReturnType<typeof endLinks> = Promise.resolve([])
  const later = (ms: number): void => {
    clearTimeout(timer)
    timer = setTimeout(() => void sweep().catch(() => later(retryMs)), ms)
    timer.unref?.()
  }
  const sweep: Sweep = () => {
    last = last
      .catch(() => [])
      .then(async () => {
        if (stopped) {
          return []
        }
        const left = await endLinks(runtime)
        if (left.length === 0) {
          retryMs = waits.retryMs
        } else if (!stopped) {
          later(retryMs)
          retryMs = Math.min(retryMs * 2, waits.lastRetryMs)
        }
        return left
      })
    return last
  }
  sweeps.set(runtime, sweep)
  later(waits.startMs)
  return () => {
    stopped = true
    clearTimeout(timer)
    sweeps.delete(runtime)
  }
}

/** Hook in bots.teamShares.remove: what the owner is told when a link would not end, else undefined. */
export async function forkEndRemovedTeammateLinks(
  runtime: LinkRuntime,
  botId: string
): Promise<string | undefined> {
  const left = await (sweeps.get(runtime) ?? (() => endLinks(runtime)))()
  const names = left.filter((link) => link.botId === botId).map((link) => link.name)
  return names.length > 0
    ? `Access removed, but this could not be disconnected yet: ${names.join(', ')}. It is tried again until it ends; you can also remove it in Connectors.`
    : undefined
}
