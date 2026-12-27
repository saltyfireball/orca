// Bot and group row colors (FORK.md "Bot row badges and colors", BAD-1159): the Color submenu of a
// bot's or group's row, and the same swatches inline in its settings. A bot's color is saved on its
// record and a group's beside its record, on their host, so every computer and phone shows it.
import React from 'react'
import { Check, Palette, Plus, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { ColorPicker } from '@/components/ui/color-picker'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { callBotRpc } from '@/lib/bot-hosts'
import { updateBot, useBots } from '@/lib/bot-catalog'
import { refreshBotHostGroups, useBotGroups } from '@/lib/bot-group-list'
import { botSidebarEntryKey } from '@/components/bots/hosts/bot-sidebar-entry-keys'
import { botErrorMessage } from '@/components/bots/core/bot-presentation'
import { SettingsInsetRow } from '@/components/bots/settings-view/BotSettingsRows'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/groups/bot-group'
import {
  FORK_BOT_ROW_PALETTE,
  forkBotRowColorOf,
  forkBotRowColorsWith,
  forkRowColorsInUse,
  normalizeForkBotRowColor
} from '../../../../shared/fork/bot-row-badges'
import {
  FORK_BOT_ROOM_COLOR_METHOD,
  type ForkBotRoomColorResult
} from '../../../../shared/fork/bot-rooms'

type PickColor = (color: string | null) => void

function colorLabel(id: (typeof FORK_BOT_ROW_PALETTE)[number]['id'], t: Translate): string {
  switch (id) {
    case 'red':
      return t('fork.botRowBadges.color.red', 'Red')
    case 'orange':
      return t('fork.botRowBadges.color.orange', 'Orange')
    case 'yellow':
      return t('fork.botRowBadges.color.yellow', 'Yellow')
    case 'green':
      return t('fork.botRowBadges.color.green', 'Green')
    case 'teal':
      return t('fork.botRowBadges.color.teal', 'Teal')
    case 'blue':
      return t('fork.botRowBadges.color.blue', 'Blue')
    case 'purple':
      return t('fork.botRowBadges.color.purple', 'Purple')
    case 'pink':
      return t('fork.botRowBadges.color.pink', 'Pink')
  }
}

const CUSTOM_START = '#3b82f6'

/** The palette, then custom colors other rows already wear. */
function useRowColorChoices(t: Translate): { hex: string; label: string; id: string }[] {
  const bots = useBots()
  const groups = useBotGroups()
  const settings = useAppStoreKey('settings')
  const inUse = forkRowColorsInUse([
    ...bots.map((bot) => forkBotRowColorOf(bot, settings, botSidebarEntryKey(bot))),
    ...groups.map((group) => group.forkRowColor)
  ])
  return [
    ...FORK_BOT_ROW_PALETTE.map(({ id, hex }) => ({ id, hex, label: colorLabel(id, t) })),
    ...inUse.map((hex) => ({ id: hex, hex, label: hex }))
  ]
}

function RowColorMenu({ current, onPick }: { current: string | null; onPick: PickColor }) {
  const t = useTranslate()
  const choices = useRowColorChoices(t)
  const listed = choices.some(({ hex }) => hex === current)
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <Palette className="size-3.5" />
        {t('fork.botRowBadges.color', 'Color')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-44">
        {choices.map(({ id, hex, label }) => (
          <ContextMenuItem key={id} onSelect={() => onPick(hex)} data-fork-bot-color-choice={id}>
            <span aria-hidden className="size-3 rounded-full" style={{ backgroundColor: hex }} />
            {label}
            {current === hex ? <Check className="ml-auto size-3.5" /> : null}
          </ContextMenuItem>
        ))}
        <ContextMenuItem
          // The native picker opens from the label; the menu stays open until a color is chosen.
          onSelect={(event) => event.preventDefault()}
        >
          <input
            type="color"
            value={current ?? CUSTOM_START}
            aria-label={t('fork.botRowBadges.colorCustom', 'Custom color')}
            onChange={(event) => onPick(event.target.value)}
            className="size-4 shrink-0 cursor-pointer rounded-full border-0 bg-transparent p-0"
          />
          {t('fork.botRowBadges.colorCustom', 'Custom color')}
          {current && !listed ? <Check className="ml-auto size-3.5" /> : null}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => onPick(null)} data-fork-bot-color-choice="none">
          <RotateCcw className="size-3.5" />
          {t('fork.botRowBadges.colorReset', 'Reset (no color)')}
          {current === null ? <Check className="ml-auto size-3.5" /> : null}
        </ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}

/** The same choices as a row of swatches, for a bot's settings and a group's Manage members. */
export function ForkRowColorSwatches({
  current,
  onPick
}: {
  current: string | null
  onPick: PickColor
}): React.JSX.Element {
  const t = useTranslate()
  const choices = useRowColorChoices(t)
  const listed = choices.some(({ hex }) => hex === current)
  const swatch =
    'size-4 cursor-pointer rounded-full border border-black/10 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:border-white/15'
  const picked = 'ring-2 ring-foreground ring-offset-2 ring-offset-background'
  return (
    <div
      role="group"
      aria-label={t('fork.botRowBadges.color', 'Color')}
      data-fork-row-color-swatches=""
      className="flex flex-wrap items-center gap-2"
    >
      <button
        type="button"
        aria-label={t('fork.botRowBadges.colorReset', 'Reset (no color)')}
        title={t('fork.botRowBadges.colorReset', 'Reset (no color)')}
        aria-pressed={current === null}
        onClick={() => onPick(null)}
        className={cn(swatch, 'bg-transparent border-border', current === null && picked)}
      />
      {choices.map(({ id, hex, label }) => (
        <button
          key={id}
          type="button"
          aria-label={label}
          title={label}
          aria-pressed={current === hex}
          style={{ backgroundColor: hex }}
          onClick={() => onPick(hex)}
          className={cn(swatch, current === hex && picked)}
        />
      ))}
      {current && !listed ? (
        <span aria-hidden style={{ backgroundColor: current }} className={cn(swatch, picked)} />
      ) : null}
      <ColorPicker
        value={current ?? CUSTOM_START}
        onChange={(next) => onPick(next.toLowerCase())}
        label={t('fork.botRowBadges.colorCustom', 'Custom color')}
        selected={Boolean(current && !listed)}
        trigger={
          <button
            type="button"
            aria-label={t('fork.botRowBadges.colorCustom', 'Custom color')}
            title={t('fork.botRowBadges.colorCustom', 'Custom color')}
            className="flex size-4 cursor-pointer items-center justify-center rounded-full border border-border bg-muted text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <Plus className="size-3" />
          </button>
        }
      />
    </div>
  )
}

/** Saves a bot's color on its record. A host too old to keep it gets this desktop's setting, as before. */
export async function setForkBotRowColor(bot: Bot, color: string | null): Promise<void> {
  const hex = normalizeForkBotRowColor(color)
  const key = botSidebarEntryKey(bot)
  const saved = await updateBot(bot, { forkRowColor: hex })
  const { settings, updateSettings } = useAppStore.getState()
  const kept = saved.forkRowColor === hex
  const legacy = settings?.forkBotRowColors
  if (kept && !(legacy && Object.hasOwn(legacy, key))) {
    return
  }
  await updateSettings({ forkBotRowColors: forkBotRowColorsWith(legacy, key, kept ? null : hex) })
}

/** Saves a group's color beside its record on its host. */
export async function setForkGroupRowColor(group: BotGroup, color: string | null): Promise<void> {
  await callBotRpc<ForkBotRoomColorResult>(group, FORK_BOT_ROOM_COLOR_METHOD, {
    groupId: group.id,
    color: normalizeForkBotRowColor(color)
  })
  await refreshBotHostGroups(group.hostId)
}

const pending = new Map<string, ReturnType<typeof setTimeout>>()

/** The last pick within a moment saves: a custom color's drag would otherwise write each step. */
function saveSoon(key: string, save: () => Promise<void>): void {
  clearTimeout(pending.get(key))
  pending.set(
    key,
    setTimeout(() => {
      pending.delete(key)
      void save().catch((error: unknown) => toast.error(botErrorMessage(error)))
    }, 150)
  )
}

export function useForkBotRowColorPick(bot: Bot): { current: string | null; pick: PickColor } {
  const current = useAppStoreKey('settings', (value) =>
    forkBotRowColorOf(bot, value, botSidebarEntryKey(bot))
  )
  return {
    current,
    pick: (color) =>
      saveSoon(`bot:${botSidebarEntryKey(bot)}`, () => setForkBotRowColor(bot, color))
  }
}

export function forkGroupRowColorPick(group: BotGroup): {
  current: string | null
  pick: PickColor
} {
  return {
    current: normalizeForkBotRowColor(group.forkRowColor),
    pick: (color) =>
      saveSoon(`group:${botSidebarEntryKey(group)}`, () => setForkGroupRowColor(group, color))
  }
}

export function ForkBotColorMenu({ bot }: { bot: Bot }): React.JSX.Element {
  const { current, pick } = useForkBotRowColorPick(bot)
  return <RowColorMenu current={current} onPick={pick} />
}

export function ForkGroupColorMenu({ group }: { group: BotGroup }): React.JSX.Element {
  const { current, pick } = forkGroupRowColorPick(group)
  return <RowColorMenu current={current} onPick={pick} />
}

/** The Sidebar color row of a bot's settings. */
export function ForkBotRowColorSetting({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const { current, pick } = useForkBotRowColorPick(bot)
  return (
    <SettingsInsetRow
      icon={<Palette />}
      title={t('fork.botRowBadges.sidebarColor', 'Sidebar color')}
      wrapEnd="button"
      end={<ForkRowColorSwatches current={current} onPick={pick} />}
    />
  )
}

/** A group's color in its Manage members dialog, read live so a pick shows at once. */
export function ForkGroupRowColorSetting({ group }: { group: BotGroup }): React.JSX.Element {
  const t = useTranslate()
  const live =
    useBotGroups().find((entry) => entry.hostId === group.hostId && entry.id === group.id) ?? group
  const { current, pick } = forkGroupRowColorPick(live)
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-sm font-medium">
        {t('fork.botRowBadges.sidebarColor', 'Sidebar color')}
      </span>
      <ForkRowColorSwatches current={current} onPick={pick} />
    </div>
  )
}
