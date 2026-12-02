// BAD-1376 (FORK.md): the host setting that lets `orca computer` act in Orca's own windows, and the
// request fields that carry it to the native providers. Keep electron out of this file (orcad loads it).
import {
  COMPUTER_ORCA_PID_PARAM,
  COMPUTER_ORCA_WINDOWS_ALLOWED_PARAM,
  readComputerUseAllowOrcaWindows
} from '../../../shared/fork/computer-own-window'

let settingsSource: (() => unknown) | null = null

/** Called with the profile store's settings reader when the host's guards start. */
export function startForkComputerOwnWindow(source: () => unknown): void {
  settingsSource = source
}

function allowOrcaWindows(): boolean {
  try {
    return readComputerUseAllowOrcaWindows(settingsSource?.() ?? null)
  } catch {
    return false
  }
}

/**
 * The params of one computer-use action with the Orca-window fields set by this host. Whatever the
 * caller sent under those names is dropped first, so no CLI flag or RPC param can lift the block;
 * an unreadable setting blocks.
 */
export function forkComputerActionParams(params: unknown): Record<string, unknown> {
  const own: Record<string, unknown> =
    typeof params === 'object' && params !== null ? { ...params } : {}
  delete own[COMPUTER_ORCA_WINDOWS_ALLOWED_PARAM]
  delete own[COMPUTER_ORCA_PID_PARAM]
  own[COMPUTER_ORCA_WINDOWS_ALLOWED_PARAM] = allowOrcaWindows()
  own[COMPUTER_ORCA_PID_PARAM] = process.pid
  return own
}
