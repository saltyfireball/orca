// Goal loop (BAD-2121, FORK.md "Goal loop"): the goals that wait, for the window's "waits for" marks.
// Kept apart from the service so the headless server never imports electron.
import { BrowserWindow, ipcMain } from 'electron'
import { FORK_GOAL_WAIT_CHANNELS } from '../../../shared/fork/goal-loop-wire'
import { forkWaitingGoals, onForkWaitingGoalsChanged } from './goal-live'

let installed = false

export function installForkGoalWaitBridge(): void {
  if (installed) {
    return
  }
  installed = true
  onForkWaitingGoalsChanged((goals) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(FORK_GOAL_WAIT_CHANNELS.changed, goals)
      }
    }
  })
  ipcMain.handle(FORK_GOAL_WAIT_CHANNELS.list, () => forkWaitingGoals())
}
