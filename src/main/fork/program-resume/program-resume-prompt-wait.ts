// BAD-1230: a resume is typed at the shell's first prompt mark, or after a wait for a shell that
// sends none.
const PROMPT_START = '\x1b]133;A'

export class ProgramResumePromptWait {
  private readonly waiters = new Map<string, () => void>()

  constructor(private readonly waitMs: number) {}

  ingest(ptyId: string, data: string): void {
    if (this.waiters.size > 0 && data.includes(PROMPT_START)) {
      this.waiters.get(ptyId)?.()
    }
  }

  wait(ptyId: string): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        if (this.waiters.get(ptyId) === done) {
          this.waiters.delete(ptyId)
        }
        resolve()
      }
      const timer = setTimeout(done, this.waitMs)
      this.waiters.set(ptyId, done)
    })
  }
}
