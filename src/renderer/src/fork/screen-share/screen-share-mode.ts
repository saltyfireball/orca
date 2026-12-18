// BAD-1969 (FORK.md "Screen share mode"): the switch, kept in this window's local storage so only a
// person at the app turns it on or off (no setting an agent can write). While on, the root element
// carries `data-fork-screen-share`, which the mode's CSS reads.
import { useSyncExternalStore } from 'react'

const STORAGE_KEY = 'blackfish.screenShareMode'
export const SCREEN_SHARE_ROOT_ATTRIBUTE = 'data-fork-screen-share'

const listeners = new Set<() => void>()
let on: boolean | null = null

function stored(): boolean {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) === 'on'
  } catch {
    return false
  }
}

function applyRoot(value: boolean): void {
  const root = globalThis.document?.documentElement
  if (root) {
    root.toggleAttribute(SCREEN_SHARE_ROOT_ATTRIBUTE, value)
  }
}

export function forkScreenShareOn(): boolean {
  if (on === null) {
    on = stored()
    applyRoot(on)
  }
  return on
}

export function setForkScreenShare(value: boolean): void {
  on = value
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, value ? 'on' : 'off')
  } catch {
    // A window with no storage keeps the mode for this session only.
  }
  applyRoot(value)
  for (const listener of listeners) {
    listener()
  }
}

export function subscribeForkScreenShare(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useForkScreenShare(): boolean {
  return useSyncExternalStore(subscribeForkScreenShare, forkScreenShareOn, () => false)
}
