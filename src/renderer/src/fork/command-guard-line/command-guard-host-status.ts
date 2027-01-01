// Command guards (FORK.md, BAD-686): each host's `fork.commandGuards.status`, read once per host and
// shared by every agent row's guard mark. No polling: a host is read when a row first needs it, again
// when a mark mounts and the answer is over a minute old, and when a mark's tooltip opens.
import { useEffect, useSyncExternalStore } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ForkCommandGuardsStatusResult } from '../../../../shared/fork/command-guards-wire'

const STALE_MS = 60_000
const ENVIRONMENT = 'environment:'

type Reader = (target: RuntimeClientTarget) => Promise<ForkCommandGuardsStatusResult>

const defaultReader: Reader = (target) =>
  callRuntimeRpc<ForkCommandGuardsStatusResult>(
    target,
    'fork.commandGuards.status',
    {},
    {
      background: true
    }
  )

let reader = defaultReader
const statuses = new Map<string, { status: ForkCommandGuardsStatusResult; at: number }>()
const reads = new Map<string, Promise<void>>()
const listeners = new Set<() => void>()

export function commandGuardHostKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? 'local' : `${ENVIRONMENT}${target.environmentId}`
}

/** The host a key names; null for '' (a workspace with no Orca host of its own). */
export function commandGuardHostTarget(key: string): RuntimeClientTarget | null {
  if (key === 'local') {
    return { kind: 'local' }
  }
  return key.startsWith(ENVIRONMENT)
    ? { kind: 'environment', environmentId: key.slice(ENVIRONMENT.length) }
    : null
}

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

/** Reads the host's status unless a fresh answer is cached; `force` reads it again anyway. */
export function loadCommandGuardHostStatus(
  target: RuntimeClientTarget,
  force = false
): Promise<void> {
  const key = commandGuardHostKey(target)
  const cached = statuses.get(key)
  const pending = reads.get(key)
  if (pending || (!force && cached && Date.now() - cached.at < STALE_MS)) {
    return pending ?? Promise.resolve()
  }
  const read = reader(target)
    .then(
      (status) => {
        statuses.set(key, { status, at: Date.now() })
        notify()
      },
      // An older host without command guards, or one that cannot answer now: no mark.
      () => undefined
    )
    .finally(() => reads.delete(key))
  reads.set(key, read)
  return read
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The host's last status; undefined until one answer has come back, and for a key of no host. */
export function useCommandGuardHostStatus(
  hostKey: string
): ForkCommandGuardsStatusResult | undefined {
  useEffect(() => {
    const target = commandGuardHostTarget(hostKey)
    if (target) {
      void loadCommandGuardHostStatus(target)
    }
  }, [hostKey])
  return useSyncExternalStore(subscribe, () => statuses.get(hostKey)?.status)
}

/** Tests only: swap the host read and drop every cached answer. */
export function resetCommandGuardHostStatusForTests(next: Reader = defaultReader): void {
  reader = next
  statuses.clear()
  reads.clear()
  notify()
}
