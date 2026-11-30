// BAD-1230: the newest accepted report time per pane and owner (pid), so an older report cannot
// replace a newer one. A pane's times go with its binding: a fresh shell or a closed pane drops them.
export class Osc7577ReportTimes {
  private readonly byPane = new Map<string, Map<number, number>>()

  /** False for a report older than the newest one taken for the same pane and owner. */
  take(paneKey: string, pid: number, time: number): boolean {
    let owners = this.byPane.get(paneKey)
    if ((owners?.get(pid) ?? 0) > time) {
      return false
    }
    if (!owners) {
      owners = new Map()
      this.byPane.set(paneKey, owners)
    }
    owners.set(pid, time)
    return true
  }

  forgetPane(paneKey: string): void {
    this.byPane.delete(paneKey)
  }

  /** Pane and owner times held. */
  get size(): number {
    let size = 0
    for (const owners of this.byPane.values()) {
      size += owners.size
    }
    return size
  }
}
