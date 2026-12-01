// BAD-1336 (FORK.md "Program Resume (OSC 7577)", Pause all holds it): an offer Pause all stopped
// keeps its record, marked held for the pane's fresh shell, so neither a restart nor the switch
// loses it; the offer is made once the switch is released.
import type { ProgramResumeRecord } from './program-resume-file'

type Records = Record<string, ProgramResumeRecord>
export type HeldOffer = {
  paneKey: string
  ptyId: string
  record: ProgramResumeRecord
  launches: boolean
}

export class ProgramResumePauseHold {
  private readonly held = new Map<string, { ptyId: string; launches: boolean }>()

  forget(paneKey: string): void {
    this.held.delete(paneKey)
  }

  /** False when the pane's program reported again since: its newer command is the one kept. */
  hold(records: Records, { paneKey, ptyId, record, launches }: HeldOffer): boolean {
    if (records[paneKey]) {
      return false
    }
    records[paneKey] = { ...record, ptyId, heldByPause: true }
    this.held.set(paneKey, { ptyId, launches })
    return true
  }

  /** Each held record still there for its shell is taken out and offered. */
  release(records: Records, offer: (held: HeldOffer) => void): void {
    for (const [paneKey, { ptyId, launches }] of this.held) {
      this.held.delete(paneKey)
      const record = records[paneKey]
      if (record?.heldByPause && record.ptyId === ptyId) {
        delete records[paneKey]
        offer({ paneKey, ptyId, record, launches })
      }
    }
  }
}
