// window.api.forkGoalWaits: the goals that wait for a pull request or their own check (FORK.md
// "Goal loop", BAD-2121).
import { ipcRenderer } from 'electron'
import {
  FORK_GOAL_WAIT_CHANNELS as CHANNELS,
  type ForkGoalWaitsApi,
  type ForkWaitingGoal
} from '../../shared/fork/goal-loop-wire'

export const forkGoalWaitsApi: ForkGoalWaitsApi = {
  list: () => ipcRenderer.invoke(CHANNELS.list),
  onChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, goals: ForkWaitingGoal[]) =>
      callback(goals)
    ipcRenderer.on(CHANNELS.changed, listener)
    return () => ipcRenderer.removeListener(CHANNELS.changed, listener)
  }
}
