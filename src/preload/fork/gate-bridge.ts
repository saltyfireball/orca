// window.api.forkGate: build slots for the workers panel (FORK.md "Build slots", BAD-2016).
import { ipcRenderer } from 'electron'
import {
  FORK_GATE_CHANNELS as CHANNELS,
  type ForkGateApi,
  type ForkGateSnapshot
} from '../../shared/fork/gate'

export const forkGateApi: ForkGateApi = {
  get: () => ipcRenderer.invoke(CHANNELS.get),
  onChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: ForkGateSnapshot) =>
      callback(snapshot)
    ipcRenderer.on(CHANNELS.changed, listener)
    return () => ipcRenderer.removeListener(CHANNELS.changed, listener)
  }
}
