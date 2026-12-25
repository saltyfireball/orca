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
import { ProgramResumePromptWait } from './program-resume-prompt-wait'
import { ProgramResumePauseHold, type HeldOffer } from './program-resume-pause-hold'
import {
  programResumeLine,
  programResumeTrust,
  sameProgramResumeCommand,
  type ProgramResumeTrust
} from './program-resume-command'
import {
  emptyProgramResumeState,
  readProgramResumeState,
  writeProgramResumeState,
  type ProgramResumeRecord,
  type ProgramResumeState
} from './program-resume-file'

import type {
  ProgramResumeDeps,
  ProgramResumeHost,
  ProgramResumeSkip,
  SpawnCommitted
} from './program-resume-types'

export class ProgramResumeService {
  private state: ProgramResumeState = emptyProgramResumeState()
  private readonly loaded: Promise<void>
  private saving: Promise<void> = Promise.resolve()
  private offering: Promise<unknown> = Promise.resolve()
  private host: ProgramResumeHost | null = null
  private readonly waitingForHost: (() => void)[] = []
  private readonly pendingTokens = new Map<string, string>()
  private readonly scanners = new Map<string, Osc7577Scanner>()
  private readonly prompts: ProgramResumePromptWait
  private readonly reportTimes = new Osc7577ReportTimes()
  private readonly pauseHold = new ProgramResumePauseHold()
  private stopPauseAllListener: (() => void) | null = null

  constructor(private readonly deps: ProgramResumeDeps) {
    this.prompts = new ProgramResumePromptWait(deps.promptWaitMs)
    this.loaded = deps.path
      ? readProgramResumeState(deps.path).then((state) => {
          this.state = state
        })
      : Promise.resolve()
  }

  attachHost(host: ProgramResumeHost): void {
    this.host = host
    this.stopPauseAllListener?.()
    this.stopPauseAllListener = host.onPauseAllReleased?.(() => this.releaseHeld()) ?? null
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
    this.pauseHold.forget(paneKey)
    if (spawn.isReattach && !(record?.heldByPause && record.ptyId === ptyId)) {
      // The process lived through the restart: its record is this run's, never an offer.
      if (record?.ptyId === ptyId && record.runId !== this.deps.runId) {
        record.runId = this.deps.runId
        this.save()
      }
      return
    }
    if (spawn.isReattach) {
      // The shell Pause all held an offer for lived through the restart: the offer still waits.
      delete this.state.records[paneKey]
      this.queueOffer(paneKey, ptyId, record!, spawn.launches)
      this.save()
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
    this.prompts.ingest(ptyId, data)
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

  private releaseHeld(): void {
    this.pauseHold.release(this.state.records, ({ paneKey, ptyId, record, launches }) =>
      this.queueOffer(paneKey, ptyId, record, launches)
    )
    this.save()
  }

  private skipped(skip: ProgramResumeSkip, held: HeldOffer): ProgramResumeSkip {
    if (skip === 'paused' && this.pauseHold.hold(this.state.records, held)) {
      this.save()
    }
    this.host?.onSkip?.(skip)
    return skip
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
    const held = { paneKey, ptyId, record, launches }
    const skip = this.skipReason(host, paneKey, launches) ?? (line === null ? 'unsupported' : null)
    if (skip) {
      console.info('[fork-program-resume] a pane resume is not offered', { paneKey, skip })
      return this.skipped(skip, held)
    }
    const prompt = this.prompts.wait(ptyId)
    const readContent = () => this.deps.content(record.argv[0], record.cwd, ptyId)
    const content = await readContent()
    const command = programResumeTrust(record.argv, record.cwd)
    const trusted = this.state.trusted.some(
      (entry) => sameProgramResumeCommand(entry, command) && entry.content === content
    )
    const pane = host.describePane?.(paneKey) ?? null
    const offer = { paneKey, ptyId, argv: record.argv, cwd: record.cwd, pane, line: line! }
    if (!trusted && !(await host.confirm!({ ...offer, remembers: content !== null }))) {
      console.info('[fork-program-resume] a person declined a pane resume', { paneKey })
      return 'declined'
    }
    // The confirm may have waited: the switch, the setting or the pane may have changed.
    const late = this.skipReason(host, paneKey, launches)
    if (late) {
      console.info('[fork-program-resume] a confirmed pane resume is not run', { paneKey, late })
      return this.skipped(late, held)
    }
    if (!trusted && content !== null) {
      this.rememberYes({ ...command, content })
    }
    await prompt
    // The yes was for the file as it was read above.
    if ((await readContent()) !== content) {
      console.info('[fork-program-resume] the program changed while its resume waited', { paneKey })
      return this.offer(paneKey, ptyId, record, launches)
    }
    // So may the wait for the prompt: checked again right before the line is typed.
    const atPrompt = this.skipReason(host, paneKey, launches)
    if (atPrompt) {
      console.info('[fork-program-resume] a pane resume is not typed', { paneKey, atPrompt })
      return this.skipped(atPrompt, held)
    }
    await host.write(ptyId, `${line}\r`)
    console.info('[fork-program-resume] resumed a program in its pane', { paneKey })
    return 'ran'
  }

  /** One yes a command: a file put back to an earlier content asks again. */
  private rememberYes(trust: ProgramResumeTrust): void {
    this.state.trusted = [
      ...this.state.trusted.filter((entry) => !sameProgramResumeCommand(entry, trust)),
      trust
    ]
    this.save()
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
