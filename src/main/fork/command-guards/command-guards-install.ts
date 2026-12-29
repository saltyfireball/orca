// Command guards (FORK.md, BAD-764): the start on a host, from its profile store alone, in the desktop
// app and the headless server alike. The runtime settles seconds after the window has loaded (later
// on a slow start), and chats are restored, adopted and started before that. Keep electron out of
// this file.
import {
  installForkWorkspaceFolders,
  type ForkWorkspaceFolderStore
} from '../workspace-folder/workspace-folder-path'
import { publishCommandGuardFallback } from './command-guards-fallback-file'
import { startForkCommandGuards, type ForkCommandGuardsStore } from './command-guards-live'

export type ForkCommandGuardsHostStore = ForkCommandGuardsStore &
  ForkWorkspaceFolderStore & { onSettingsChanged?: (listener: () => void) => unknown }

export function installForkCommandGuards(store: ForkCommandGuardsHostStore): void {
  // A folder workspace's terminal is guarded at its folder, so the lookup starts with the guards.
  installForkWorkspaceFolders({ parts: { host: { requireStore: () => store } } })
  startForkCommandGuards({ parts: { host: { requireStore: () => store } } })
  // BAD-2076: the hook script reads what the settings allow from a file while Orca is not running.
  store.onSettingsChanged?.(() => void publishCommandGuardFallback())
}
