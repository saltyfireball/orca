// BAD-1230 (FORK.md "Program Resume (OSC 7577)"): a program in a pane announces the command that
// brings it back; after an app restart that lost the pane's process, the pane's fresh shell is
// offered that command under Resume work on restart. The announcement is untrusted pane output: it
// counts only with the pane's own token, a person confirms the exact line before a command's
// first run, and nothing runs while Pause all is on, for a pane a person closed, or for a pane whose
// catalog agent Orca resumes itself.
import { randomBytes } from 'node:crypto'
import { createOsc7577Scanner, mayHoldOsc7577, type Osc7577Scanner } from './osc7577-scanner'
import { readOsc7577Report } from './osc7577-report'
import { Osc7577ReportTimes } from './osc7577-report-times'
import {
  programResumeLine,
  programResumeTrust,
  sameProgramResumeTrust
} from './program-resume-command'
import {
  emptyProgramResumeState,
  readProgramResumeState,
  writeProgramResumeState,
  type ProgramResumeRecord,
  type ProgramResumeState
} from './program-resume-file'

const PROMPT_START = '\x1b]133;A'

export type ProgramResumeOffer = {
  paneKey: string
  ptyId: string
  argv: readonly string[]
  cwd: string | null
  /** Exactly what is typed into the pane. */
  line: string
}

export type ProgramResumeSkip =
  | 'setting-off'
  | 'own-resume'
  | 'pane-closed'
  | 'paused'
  | 'unsupported'
  | 'no-confirm'

/** What needs the runtime; attached once it settles. Until then offers wait. */
export type ProgramResumeHost = {
  resumeWorkOnRestart: () => boolean
  paused: () => boolean
  paneExists: (paneKey: string) => boolean
  /** The pane has Orca's own resume for a catalog agent (a saved agent session). */
  hasOwnResume: (paneKey: string) => boolean
  /** Null where no person can answer (a server); nothing is offered there. */
  confirm: ((offer: ProgramResumeOffer) => Promise<boolean>) | null
  write: (ptyId: string, data: string) => Promise<boolean> | boolean
}

export type ProgramResumeDeps = {
  path: string | null
  nowMs: () => number
  runId: string
  platform: NodeJS.Platform
  /** A terminal running as root accepts no report (the protocol's elevated rule). */
  elevated: boolean
  promptWaitMs: number
}

export type SpawnCommitted = {
  paneKey: string | null
  ptyId: string
  isReattach: boolean
  /** The spawn carries a launch of its own (Orca resuming a catalog agent, or a startup command). */
  launches: boolean
}

export class ProgramResumeService {
  private state: ProgramResumeState = emptyProgramResumeState()
  private readonly loaded: Promise<void>
  private saving: Promise<void> = Promise.resolve()
  private offering: Promise<unknown> = Promise.resolve()
  private host: ProgramResumeHost | null = null
  private readonly waitingForHost: (() => void)[] = []
  private readonly pendingTokens = new Map<string, string>()
  private readonly scanners = new Map<string, Osc7577Scanner>()
  private readonly promptWaiters = new Map<string, () => void>()
  private readonly reportTimes = new Osc7577ReportTimes()

  constructor(private readonly deps: ProgramResumeDeps) {
    this.loaded = deps.path
      ? readProgramResumeState(deps.path).then((state) => {
          this.state = state
        })
      : Promise.resolve()
  }

  attachHost(host: ProgramResumeHost): void {
    this.host = host
    void this.loaded.then(() => {
      this.pruneClosedPanes(host)
      this.waitingForHost.splice(0).forEach((run) => run())
    })
  }

  /** A fresh token for the PTY about to start in this pane; bound to it once the spawn commits. */
  mintToken(paneKey: string): string {
    const token = randomBytes(24).toString('base64url')
    this.pendingTokens.set(paneKey, token)
    return token
  }

  async spawnCommitted(spawn: SpawnCommitted): Promise<void> {
    const { paneKey, ptyId } = spawn
    if (!paneKey) {
      return
    }
    const token = this.pendingTokens.get(paneKey)
    this.pendingTokens.delete(paneKey)
    await this.loaded
    const record = this.state.records[paneKey]
    if (spawn.isReattach) {
      // The process lived through the restart: its record is this run's, never an offer.
      if (record?.ptyId === ptyId && record.runId !== this.deps.runId) {
        record.runId = this.deps.runId
        this.save()
      }
      return
    }
    for (const [id, binding] of Object.entries(this.state.bindings)) {
      if (binding.paneKey === paneKey) {
        delete this.state.bindings[id]
      }
    }
    this.reportTimes.forgetPane(paneKey)
    if (token) {
      this.state.bindings[ptyId] = { paneKey, token, at: this.deps.nowMs() }
    }
    if (record) {
      // A new process, even under the old PTY id (a terminal host restores a lost session under
      // its id): the announced command is offered at most this once.
      delete this.state.records[paneKey]
      if (record.runId !== this.deps.runId) {
        this.queueOffer(paneKey, ptyId, record, spawn.launches)
      }
    }
    this.save()
  }

  /** Every PTY chunk, in order. Cheap unless the chunk holds a report or a waited-for prompt. */
  ingest(ptyId: string, data: string): void {
    if (this.promptWaiters.size > 0 && data.includes(PROMPT_START)) {
      this.promptWaiters.get(ptyId)?.()
    }
    let scanner = this.scanners.get(ptyId)
    if (!scanner) {
      if (!mayHoldOsc7577(data)) {
        return
      }
      scanner = createOsc7577Scanner()
      this.scanners.set(ptyId, scanner)
    }
    const bodies = scanner.scan(data)
    if (scanner.idle()) {
      this.scanners.delete(ptyId)
    }
    if (bodies.length === 0) {
      return
    }
    const receivedAt = this.deps.nowMs()
    void this.loaded.then(() => bodies.forEach((body) => this.accept(ptyId, body, receivedAt)))
  }

  /** Resolves once every offer started so far has been answered and written (tests, shutdown). */
  async idle(): Promise<void> {
    await this.loaded
    await this.offering
    await this.saving
  }

  record(paneKey: string): ProgramResumeRecord | undefined {
    return this.state.records[paneKey]
  }

  /** Pane and owner report times held (tests: they go with the pane's binding). */
  readonly reportTimesHeld = (): number => this.reportTimes.size

  private accept(ptyId: string, body: string, receivedAtMs: number): void {
    const binding = this.state.bindings[ptyId]
    if (!binding || this.deps.elevated) {
      return
    }
    const outcome = readOsc7577Report(body, binding.token, Math.floor(receivedAtMs / 1000))
    if (outcome.kind === 'ignored') {
      return
    }
    const { paneKey } = binding
    const current = this.state.records[paneKey]
    if (outcome.kind === 'rejected') {
      // A rejected report still says the owner's command changed: its old one must not run.
      if (outcome.pid !== null && current?.pid === outcome.pid) {
        delete this.state.records[paneKey]
        this.save()
      }
      return
    }
    if (!this.reportTimes.take(paneKey, outcome.pid, outcome.time)) {
      return
    }
    if (outcome.kind === 'clear') {
      if (current?.pid === outcome.pid) {
        delete this.state.records[paneKey]
        this.save()
      }
      return
    }
    const { pid, time, argv, cwd } = outcome
    this.state.records[paneKey] = { ptyId, pid, time, argv, cwd, runId: this.deps.runId }
    this.save()
  }

  private queueOffer(
    paneKey: string,
    ptyId: string,
    record: ProgramResumeRecord,
    launches: boolean
  ): void {
    const run = (): void => {
      // One confirm at a time.
      this.offering = this.offering.then(() =>
        this.offer(paneKey, ptyId, record, launches).catch((error: unknown) => {
          console.warn('[fork-program-resume] offering a resume failed', error)
        })
      )
    }
    if (this.host) {
      run()
    } else {
      this.waitingForHost.push(run)
    }
  }

  private skipReason(
    host: ProgramResumeHost,
    paneKey: string,
    launches: boolean
  ): ProgramResumeSkip | null {
    if (!host.resumeWorkOnRestart()) {
      return 'setting-off'
    }
    if (launches || host.hasOwnResume(paneKey)) {
      return 'own-resume'
    }
    if (!host.paneExists(paneKey)) {
      return 'pane-closed'
    }
    if (host.paused()) {
      return 'paused'
    }
    return host.confirm ? null : 'no-confirm'
  }

  private async offer(
    paneKey: string,
    ptyId: string,
    record: ProgramResumeRecord,
    launches: boolean
  ): Promise<ProgramResumeSkip | 'declined' | 'ran'> {
    const host = this.host!
    const line = this.deps.platform === 'win32' ? null : programResumeLine(record.argv, record.cwd)
    const skip = this.skipReason(host, paneKey, launches) ?? (line === null ? 'unsupported' : null)
    if (skip) {
      console.info('[fork-program-resume] a pane resume is not offered', { paneKey, skip })
      return skip
    }
    const trust = programResumeTrust(record.argv, record.cwd)
    const trusted = this.state.trusted.some((entry) => sameProgramResumeTrust(entry, trust))
    const offer = { paneKey, ptyId, argv: record.argv, cwd: record.cwd, line: line! }
    if (!trusted && !(await host.confirm!(offer))) {
      console.info('[fork-program-resume] a person declined a pane resume', { paneKey })
      return 'declined'
    }
    // The confirm may have waited: the switch, the setting or the pane may have changed.
    const late = this.skipReason(host, paneKey, launches)
    if (late) {
      console.info('[fork-program-resume] a confirmed pane resume is not run', { paneKey, late })
      return late
    }
    if (!trusted) {
      this.state.trusted.push(trust)
      this.save()
    }
    await this.waitForPrompt(ptyId)
    // So may the wait for the prompt: checked again right before the line is typed.
    const atPrompt = this.skipReason(host, paneKey, launches)
    if (atPrompt) {
      console.info('[fork-program-resume] a pane resume is not typed', { paneKey, atPrompt })
      return atPrompt
    }
    await host.write(ptyId, `${line}\r`)
    console.info('[fork-program-resume] resumed a program in its pane', { paneKey })
    return 'ran'
  }

  /** The shell's first prompt mark, or the wait's end for a shell that sends none. */
  private waitForPrompt(ptyId: string): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.promptWaiters.delete(ptyId)
        resolve()
      }
      const timer = setTimeout(done, this.deps.promptWaitMs)
      this.promptWaiters.set(ptyId, done)
    })
  }

  private pruneClosedPanes(host: ProgramResumeHost): void {
    let changed = false
    for (const paneKey of Object.keys(this.state.records)) {
      if (!host.paneExists(paneKey)) {
        delete this.state.records[paneKey]
        changed = true
      }
    }
    for (const [ptyId, binding] of Object.entries(this.state.bindings)) {
      if (!host.paneExists(binding.paneKey)) {
        delete this.state.bindings[ptyId]
        this.reportTimes.forgetPane(binding.paneKey)
        changed = true
      }
    }
    if (changed) {
      this.save()
    }
  }

  private save(): void {
    const path = this.deps.path
    if (!path) {
      return
    }
    const snapshot = structuredClone(this.state)
    this.saving = this.saving
      .then(() => writeProgramResumeState(path, snapshot))
      .catch((error: unknown) => {
        console.warn('[fork-program-resume] saving resume records failed', error)
      })
  }
}
