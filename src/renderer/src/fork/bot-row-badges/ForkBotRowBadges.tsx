// Bot row badges and color (FORK.md "Bot row badges and colors"): count pills beside a bot's
// name, an idle look for its picture, and the per-bot tint. Every input is a count or state the
// row already holds, so the pills agree with the row's own line and status dots.
import React, { useEffect } from 'react'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import {
  forkBotRowBadgesEnabled,
  forkBotRowColor,
  forkBotRowColorOf,
  forkBotRowColorsWith,
  forkBotRowColorStyle,
  forkBotRowState,
  type ForkBotRowCounts,
  type ForkBotRowState
} from '../../../../shared/fork/bot-row-badges'
import { botSidebarEntryKey } from '@/components/bots/hosts/bot-sidebar-entry-keys'
import { setForkBotRowColor } from './ForkBotColorMenu'

export type ForkBotRowDecor = {
  state: ForkBotRowState
  counts: ForkBotRowCounts
  /** The badge setting; the color shows either way. */
  badges: boolean
  color: string | null
}

export function useForkBotRowDecor(
  bot: Bot,
  input: { counts: ForkBotRowCounts; offline: boolean; stopped: boolean }
): ForkBotRowDecor {
  // Primitive selections, so unrelated settings writes do not repaint every row.
  const badges = useAppStoreKey('settings', (value) => forkBotRowBadgesEnabled(value))
  const key = botSidebarEntryKey(bot)
  const color = useAppStoreKey('settings', (value) => forkBotRowColorOf(bot, value, key))
  const legacy = useAppStoreKey('settings', (value) => forkBotRowColor(value, key))
  useMoveLegacyColor(bot, input.offline ? null : legacy)
  const state = forkBotRowState({ ...input, paused: bot.paused })
  return { state, counts: input.counts, badges, color }
}

// Keys tried this run, so a host that cannot keep the color is asked once, not on every render.
const moving = new Set<string>()

/** BAD-1159: a color this desktop kept for a bot moves onto the bot's record, once, so every
 *  computer and phone shows it; a bot whose record already has one keeps its record's. */
function useMoveLegacyColor(bot: Bot, legacy: string | null): void {
  const key = botSidebarEntryKey(bot)
  const unset = bot.forkRowColor === undefined
  useEffect(() => {
    if (!legacy || moving.has(key)) {
      return
    }
    moving.add(key)
    if (!unset) {
      const { settings, updateSettings } = useAppStore.getState()
      void updateSettings({
        forkBotRowColors: forkBotRowColorsWith(settings?.forkBotRowColors, key, null)
      })
      return
    }
    void setForkBotRowColor(bot, legacy).catch(() => moving.delete(key))
  }, [bot, key, legacy, unset])
}

/** The pills: Needs you in the attention color, then Working with the working spinner. */
export function ForkBotRowPills({ decor }: { decor: ForkBotRowDecor }): React.JSX.Element | null {
  const t = useTranslate()
  const { state, counts } = decor
  if (!decor.badges || state === 'offline' || state === 'paused') {
    return null
  }
  const needsYou =
    counts.needsYou > 0
      ? t('fork.botRowBadges.needYou', '{{count}} need you', {
          count: counts.needsYou,
          defaultValue_one: '{{count}} needs you'
        })
      : null
  const working =
    counts.working > 0
      ? t('fork.botRowBadges.working', '{{count}} working', { count: counts.working })
      : null
  if (!needsYou && !working) {
    return null
  }
  return (
    <span className="flex shrink-0 items-center gap-1" data-fork-bot-row-pills="">
      {needsYou ? (
        <span
          role="img"
          aria-label={needsYou}
          title={needsYou}
          data-fork-bot-needs-you={counts.needsYou}
          className="flex h-4 min-w-4 items-center justify-center rounded-full bg-agent-question px-1 text-[10px] leading-none font-semibold text-white tabular-nums"
        >
          {counts.needsYou}
        </span>
      ) : null}
      {working ? (
        <span
          role="img"
          aria-label={working}
          title={working}
          data-fork-bot-working={counts.working}
          className="flex h-4 items-center gap-0.5 rounded-full bg-agent-working/15 px-1 text-[10px] leading-none font-semibold text-foreground tabular-nums"
        >
          <AgentWorkingSpinner size={8} className="size-2" />
          {counts.working}
        </span>
      ) : null}
    </span>
  )
}

/** An idle bot's picture is quieter than a working or waiting one's. */
export function forkBotRowAvatarClassName(decor: ForkBotRowDecor | null | undefined): string {
  return decor?.badges && decor.state === 'idle' ? 'opacity-70 grayscale-[40%]' : ''
}

/** The tint over the row, and a ring for the picture's wrapper. Parent must be `relative`. */
export function ForkBotRowTint({
  color
}: {
  color: string | null | undefined
}): React.JSX.Element | null {
  return color ? (
    <span
      aria-hidden
      data-fork-bot-color={color}
      className="pointer-events-none absolute inset-0 rounded-[inherit]"
      style={forkBotRowColorStyle(color)}
    />
  ) : null
}

export function forkBotRowRingClassName(): string {
  return 'rounded-md'
}

export function forkBotRowRingStyle(
  color: string | null | undefined
): React.CSSProperties | undefined {
  return color ? { boxShadow: `0 0 0 2px ${color}` } : undefined
}

/** The folded Bots header's total: how many bots need you, after the faces. */
export function ForkBotHeaderRollup({ count }: { count: number }): React.JSX.Element | null {
  const t = useTranslate()
  const badges = useAppStoreKey('settings', (value) => forkBotRowBadgesEnabled(value))
  if (!badges || count <= 0) {
    return null
  }
  const label = t('fork.botRowBadges.needYou', '{{count}} need you', {
    count,
    defaultValue_one: '{{count}} needs you'
  })
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-fork-bot-header-needs-you={count}
      className="ml-1 flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-agent-question px-1 text-[10px] leading-none font-semibold text-white tabular-nums"
    >
      {count}
    </span>
  )
}
