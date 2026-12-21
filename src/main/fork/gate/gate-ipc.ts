// BAD-2016 (FORK.md "Build slots"): the window's side of the slots. Reads the slot count from
// settings and pushes every change to the main window for the workers panel.
import { ipcMain } from 'electron'
import { FORK_GATE_CHANNELS as CHANNELS } from '../../../shared/fork/gate'
import { mainWindow } from '../../window/app-window-registry'
import { forkGateSnapshot, installForkGateSettings, onForkGateChanged } from './gate-service'

export function installForkGateApp(read: () => { forkGateSlots?: number } | undefined): void {
  installForkGateSettings(read)
  ipcMain.handle(CHANNELS.get, () => forkGateSnapshot())
  onForkGateChanged((snapshot) => {
    const window = mainWindow()
    if (window && !window.isDestroyed()) {
      window.webContents.send(CHANNELS.changed, snapshot)
    }
  })
}
