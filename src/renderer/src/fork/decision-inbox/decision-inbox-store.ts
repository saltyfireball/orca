// Decision inbox (FORK.md "Idle recovery"): the one live copy of the inbox the toolbar button and
// the dialog share. It reads `window.api.forkIdleRecovery` when its first reader arrives and
// again on each change event; nothing polls. With no reader it holds nothing and listens to
// nothing, which is the case for as long as the inbox is off (`forkDecisionInboxOn`).
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  readIdleRecoverySettings,
  type IdleRecoveryMode
} from '../../../../shared/fork/idle-recovery-settings'
import {
  forkAgentGuardPausedCount,
  useForkAgentGuardPausedCount
} from '../agent-guards/agent-guards-store'
import { useForkBlockedChats, forkHasBlockedChats } from './blocked-chats'
import { readPrBabysitSettings } from '../../../../shared/fork/pr-babysit'
import { forkBotRoomHopLimit, forkBotRoomTurnCap } from '../../../../shared/fork/bot-room-hops'
import { isBotsEnabled } from '../../../../shared/bots-switch'
import type {
  ForkIdleRecoveryApi,
  ForkIdleRecoveryInboxResult
} from '../../../../shared/fork/idle-recovery-wire'
import { forkBoardEnabled } from '../letters/board-store'
import {
  forkBotAsksEnabled,
  readForkBotAsks,
  setForkBotAsksInboxOpenReader,
  useForkBotAsks,
  useForkBotAsksEnabled
} from '../bot-asks/bot-asks-store'

export type DecisionInboxSnapshot = {
  result: ForkIdleRecoveryInboxResult | null
  /** This window's clock when `result` arrived. */
  receivedAt: number
  error: string | null
}

const EMPTY: DecisionInboxSnapshot = { result: null, receivedAt: 0, error: null }

let snapshot = EMPTY
let stopListening: (() => void) | null = null
/** Bumped on every read and on detach, so a slow reply never overwrites a newer one. */
let generation = 0
const readers = new Set<() => void>()

let open = false
const openListeners = new Set<() => void>()

export function forkIdleRecoveryBridge(): ForkIdleRecoveryApi | null {
  return window.api?.forkIdleRecovery ?? null
}

export function forkIdleRecoveryMode(): IdleRecoveryMode {
  return readIdleRecoverySettings(useAppStore.getState().settings).mode
}

export function useForkIdleRecoveryMode(): IdleRecoveryMode {
  return useAppStoreKey('settings', (settings) => readIdleRecoverySettings(settings).mode)
}

type InboxSettings = Parameters<typeof readIdleRecoverySettings>[0] &
  Parameters<typeof readPrBabysitSettings>[0] &
  Parameters<typeof isBotsEnabled>[0] & {
    forkBotRoomHopLimit?: number
    forkBotRoomTurnCap?: number
  }

/** The inbox is on while idle recovery is, while the PR babysitter has a repo (SLRM-2386), or while
 *  a bot room's held chain can wait in it (BAD-801: bots on and a hop limit or, BAD-844, a turn cap set). */
export function forkDecisionInboxOn(settings: InboxSettings): boolean {
  return (
    readIdleRecoverySettings(settings).mode !== 'off' ||
    readPrBabysitSettings(settings).repos.length > 0 ||
    (isBotsEnabled(settings) &&
      (forkBotRoomHopLimit(settings) > 0 || forkBotRoomTurnCap(settings) > 0))
  )
}

/** On as above, or while an agent guard holds an agent paused (SLRM-2385) or a chat here stopped on
 *  an action Auto mode blocked (BAD-2153). */
export function useForkDecisionInboxOn(): boolean {
  const on = useAppStoreKey(
    'settings',
    (settings) => settings !== null && forkDecisionInboxOn(settings)
  )
  const blocked = useForkBlockedChats()
  return useForkAgentGuardPausedCount() > 0 || blocked || on
}

/**
 * True when the inbox can be shown: it is on and this build has the bridge, or the board is on
 * (SLRM-2389: its asks are listed here too), or a bot asks something (SLRM-2453).
 */
export function forkDecisionInboxAvailable(): boolean {
  return (
    ((forkDecisionInboxOn(useAppStore.getState().settings as InboxSettings) ||
      forkAgentGuardPausedCount() > 0 ||
      forkHasBlockedChats()) &&
      forkIdleRecoveryBridge() !== null) ||
    forkBoardEnabled() ||
    (forkBotAsksEnabled() && readForkBotAsks().length > 0)
  )
}

/** The bot asks the inbox lists and counts (SLRM-2453); none while they are off. */
export function useForkDecisionInboxBotAsks(): ReturnType<typeof useForkBotAsks>['asks'] {
  return useForkBotAsks(useForkBotAsksEnabled()).asks
}

function publish(next: DecisionInboxSnapshot): void {
  snapshot = next
  for (const reader of readers) {
    reader()
  }
}

/** Read the inbox again now. A no-op with no reader or no bridge. */
export async function refreshForkDecisionInbox(): Promise<void> {
  const bridge = forkIdleRecoveryBridge()
  if (!bridge || readers.size === 0) {
    return
  }
  generation += 1
  const mine = generation
  try {
    const result = await bridge.inbox()
    if (mine === generation) {
      publish({ result, receivedAt: Date.now(), error: null })
    }
  } catch (failure) {
    if (mine === generation) {
      publish({
        ...snapshot,
        error: failure instanceof Error ? failure.message : String(failure)
      })
    }
  }
}

function subscribeLive(reader: () => void): () => void {
  readers.add(reader)
  if (readers.size === 1) {
    stopListening =
      forkIdleRecoveryBridge()?.onChanged(() => void refreshForkDecisionInbox()) ?? null
    void refreshForkDecisionInbox()
  }
  return () => {
    readers.delete(reader)
    if (readers.size === 0) {
      stopListening?.()
      stopListening = null
      generation += 1
      snapshot = EMPTY
    }
  }
}

function subscribeNothing(): () => void {
  return () => {}
}

/** The live inbox while `enabled`; the empty snapshot, with nothing read, while not. */
export function useForkDecisionInbox(enabled: boolean): DecisionInboxSnapshot {
  return useSyncExternalStore(enabled ? subscribeLive : subscribeNothing, () =>
    enabled ? snapshot : EMPTY
  )
}

function setOpen(next: boolean): void {
  if (open === next) {
    return
  }
  open = next
  for (const listener of openListeners) {
    listener()
  }
}

function subscribeOpen(listener: () => void): () => void {
  openListeners.add(listener)
  return () => {
    openListeners.delete(listener)
  }
}

export function openForkDecisionInbox(): void {
  if (forkDecisionInboxAvailable()) {
    setOpen(true)
  }
}

export function closeForkDecisionInbox(): void {
  setOpen(false)
}

// The open inbox shows every bot ask, so one that arrives then is on screen (SLRM-2453).
setForkBotAsksInboxOpenReader(() => open)

export function useForkDecisionInboxOpen(): boolean {
  return useSyncExternalStore(subscribeOpen, () => open)
}
