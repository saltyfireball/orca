// BAD-2016 (FORK.md "Build slots"): this machine's build slots, shared by every workers panel
// through one subscription.
import { useSyncExternalStore } from 'react'
import type { ForkGateSnapshot } from '../../../../shared/fork/gate'

let snapshot: ForkGateSnapshot | null = null
const listeners = new Set<() => void>()
let stopBridge: (() => void) | null = null

function publish(next: ForkGateSnapshot): void {
  snapshot = next
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  // Absent in tests and in windows without the preload bridge.
  const bridge = window.api?.forkGate
  if (bridge && !stopBridge) {
    let pushed = false
    const off = bridge.onChanged((next) => {
      pushed = true
      publish(next)
    })
    stopBridge = off
    void bridge
      .get()
      .then((current) => {
        // A push that arrived first is newer than this answer.
        if (!pushed && stopBridge === off) {
          publish(current)
        }
      })
      .catch(() => undefined)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && stopBridge) {
      stopBridge()
      stopBridge = null
      snapshot = null
    }
  }
}

function read(): ForkGateSnapshot | null {
  return snapshot
}

export function useForkGate(): ForkGateSnapshot | null {
  return useSyncExternalStore(subscribe, read, read)
}
