import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProgramResumeService, type ProgramResumeHost } from './program-resume-service'
import { PROGRAM_RESUME_MAX_LINE_BYTES } from './program-resume-command'

const PANE = 'tab-1:leaf-1'
const OTHER_PANE = 'tab-2:leaf-2'
const NOW_MS = 1_795_543_200_000

let dir: string
let path: string
let runs = 0

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'program-resume-'))
  path = join(dir, 'fork-program-resume.json')
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** One app run: a new service over the same file, as after a restart. */
function appRun(host: Partial<ProgramResumeHost> = {}) {
  const service = new ProgramResumeService({
    path,
    nowMs: () => NOW_MS,
    runId: `run-${++runs}`,
    platform: 'linux',
    elevated: false,
    promptWaitMs: 50
  })
  const confirm = vi.fn(host.confirm ?? (async () => true))
  const write = vi.fn(() => true)
  service.attachHost({
    resumeWorkOnRestart: () => true,
    paused: () => false,
    paneExists: () => true,
    hasOwnResume: () => false,
    write,
    ...host,
    confirm
  })
  return { service, confirm, write }
}

/** What a program writes to its terminal, built the way the adopters build it. */
function announce(token: string, argv: string[], cwd?: string, time = NOW_MS / 1000): string {
  const encoded = argv.map((arg) => Buffer.from(arg).toString('base64')).join(',')
  let body = `pid=4242:time=${time}:argv=${encoded}`
  if (cwd) {
    body += `:cwd=${Buffer.from(cwd).toString('base64')}`
  }
  const mac = createHash('sha256').update(`${body}:${token}`).digest('hex')
  return `\x1b]7577;${body}:mac=${mac}\x1b\\`
}

/** A pane's shell starts, its program announces itself, and the app goes down. */
async function programAnnounced(argv: string[], cwd?: string, pane = PANE): Promise<void> {
  const { service } = appRun()
  const token = service.mintToken(pane)
  await service.spawnCommitted({
    paneKey: pane,
    ptyId: 'pty-1',
    isReattach: false,
    launches: false
  })
  const report = announce(token, argv, cwd)
  service.ingest('pty-1', `$ pi\r\n${report.slice(0, 20)}`)
  service.ingest('pty-1', `${report.slice(20)}pi ready\r\n`)
  await service.idle()
}

/** The next app start restores the pane with a fresh shell, under the lost session's PTY id. */
async function paneRestored(host: Partial<ProgramResumeHost> = {}, launches = false) {
  const run = appRun(host)
  run.service.mintToken(PANE)
  await run.service.spawnCommitted({ paneKey: PANE, ptyId: 'pty-1', isReattach: false, launches })
  run.service.ingest('pty-1', 'login banner\r\n\x1b]133;A\x07$ ')
  await run.service.idle()
  return run
}

describe('Program Resume across an app restart', () => {
  it('asks with the exact line, types it into the restored pane, and remembers the yes', async () => {
    await programAnnounced(['pi', '--session', "it's 1"], '/work/demo project')
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    const first = await paneRestored()
    const line = "cd '/work/demo project' && command pi --session 'it'\\''s 1'"
    expect(first.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ paneKey: PANE, ptyId: 'pty-1', line })
    )
    expect(first.write).toHaveBeenCalledWith('pty-1', `${line}\r`)

    await programAnnounced(['pi', '--session', "it's 1"], '/work/demo project')
    const second = await paneRestored()
    expect(second.confirm).not.toHaveBeenCalled()
    expect(second.write).toHaveBeenCalledWith('pty-1', `${line}\r`)
  })

  it('runs nothing while Pause all is on, for a closed pane, or with Orca resuming its agent', async () => {
    for (const [host, launches] of [
      [{ paused: () => true }, false],
      [{ paneExists: () => false }, false],
      [{ hasOwnResume: () => true }, false],
      [{ resumeWorkOnRestart: () => false }, false],
      [{}, true]
    ] as const) {
      await programAnnounced(['crush', '--session', 'abc'])
      const run = await paneRestored(host, launches)
      expect(run.confirm).not.toHaveBeenCalled()
      expect(run.write).not.toHaveBeenCalled()
      expect(run.service.record(PANE)).toBeUndefined()
    }
  })

  it('does not run a declined program, then or at the next restart', async () => {
    await programAnnounced(['hermes', '--resume', 's1'])
    const declined = await paneRestored({ confirm: vi.fn(async () => false) })
    expect(declined.write).not.toHaveBeenCalled()
    const next = await paneRestored()
    expect(next.confirm).not.toHaveBeenCalled()
    expect(next.write).not.toHaveBeenCalled()
  })

  it('does not run when Pause all is turned on while the confirm is open', async () => {
    await programAnnounced(['pi'])
    let paused = false
    const run = await paneRestored({
      paused: () => paused,
      confirm: vi.fn(async () => {
        paused = true
        return true
      })
    })
    expect(run.write).not.toHaveBeenCalled()
  })

  it('offers nothing for a pane whose process lived through the restart', async () => {
    await programAnnounced(['pi'])
    const run = appRun()
    run.service.mintToken(PANE)
    await run.service.spawnCommitted({
      paneKey: PANE,
      ptyId: 'pty-1',
      isReattach: true,
      launches: false
    })
    await run.service.idle()
    expect(run.confirm).not.toHaveBeenCalled()
    expect(run.service.record(PANE)?.argv).toEqual(['pi'])
  })

  it("ignores a report signed with another pane's token, a clear removes the record", async () => {
    const { service } = appRun()
    const token = service.mintToken(PANE)
    const otherToken = service.mintToken(OTHER_PANE)
    await service.spawnCommitted({
      paneKey: PANE,
      ptyId: 'pty-1',
      isReattach: false,
      launches: false
    })
    await service.spawnCommitted({
      paneKey: OTHER_PANE,
      ptyId: 'pty-9',
      isReattach: false,
      launches: false
    })
    service.ingest('pty-1', announce(otherToken, ['pi']))
    await service.idle()
    expect(service.record(PANE)).toBeUndefined()
    service.ingest('pty-1', announce(token, ['pi']))
    await service.idle()
    expect(service.record(PANE)?.argv).toEqual(['pi'])
    const body = `pid=4242:time=${NOW_MS / 1000}:clear=1`
    const mac = createHash('sha256').update(`${body}:${token}`).digest('hex')
    service.ingest('pty-1', `\x1b]7577;${body}:mac=${mac}\x07`)
    await service.idle()
    expect(service.record(PANE)).toBeUndefined()
    expect(JSON.parse(await readFile(path, 'utf8')).records).toEqual({})
  })

  it('asks again when the arguments or the folder differ from the ones a person said yes to', async () => {
    await programAnnounced(['pi', '--session', 'one'], '/work/a')
    expect((await paneRestored()).confirm).toHaveBeenCalledTimes(1)

    for (const [argv, cwd] of [
      [['pi', '--session', 'two'], '/work/a'],
      [['pi', '--session', 'one'], '/work/b'],
      [['pi', '--session', 'one'], undefined]
    ] as const) {
      await programAnnounced([...argv], cwd)
      const run = await paneRestored({ confirm: vi.fn(async () => false) })
      expect(run.confirm).toHaveBeenCalledTimes(1)
      expect(run.write).not.toHaveBeenCalled()
    }

    await programAnnounced(['pi', '--session', 'one'], '/work/a')
    const same = await paneRestored()
    expect(same.confirm).not.toHaveBeenCalled()
    expect(same.write).toHaveBeenCalledWith('pty-1', 'cd /work/a && command pi --session one\r')
  })

  it('asks again for an executable trusted by name alone in an older file', async () => {
    await programAnnounced(['pi'])
    const saved = JSON.parse(await readFile(path, 'utf8'))
    await writeFile(path, JSON.stringify({ ...saved, trusted: ['pi'] }))
    const run = await paneRestored({ confirm: vi.fn(async () => false) })
    expect(run.confirm).toHaveBeenCalledTimes(1)
    expect(run.write).not.toHaveBeenCalled()
  })

  it('never offers a shell, an interpreter, a wrapper, a builtin or a keyword', async () => {
    for (const argv of [
      ['bash', '-c', 'echo hi'],
      ['/bin/zsh'],
      ['/usr/bin/python3', 'agent.py'],
      ['python3.12', '-m', 'agent'],
      ['node', 'agent.js'],
      ['env', 'pi'],
      ['sudo', 'pi'],
      ['xargs', 'pi'],
      ['nohup', 'pi'],
      ['eval', 'pi'],
      ['.', 'script'],
      ['source', 'script'],
      ['cd', '/tmp'],
      ['export', 'A=1'],
      ['if'],
      ['time', 'pi']
    ]) {
      await programAnnounced(argv)
      const run = await paneRestored()
      expect(run.confirm, argv.join(' ')).not.toHaveBeenCalled()
      expect(run.write, argv.join(' ')).not.toHaveBeenCalled()
    }
    expect(JSON.parse(await readFile(path, 'utf8').catch(() => '{"trusted":[]}')).trusted).toEqual(
      []
    )
  })

  it('never offers a line over 1 KB', async () => {
    const fits = 'a'.repeat(PROGRAM_RESUME_MAX_LINE_BYTES - 'command pi '.length)
    await programAnnounced(['pi', fits])
    expect((await paneRestored()).write).toHaveBeenCalledWith('pty-1', `command pi ${fits}\r`)

    await programAnnounced(['pi', `${fits}b`])
    const over = await paneRestored()
    expect(over.confirm).not.toHaveBeenCalled()
    expect(over.write).not.toHaveBeenCalled()
  })

  it('does not type the line when Pause all or a close comes while it waits for the prompt', async () => {
    for (const trustedFirst of [false, true]) {
      for (const change of ['pause', 'close', 'setting'] as const) {
        const argv = ['crush', `--${change}`]
        if (trustedFirst) {
          await programAnnounced(argv)
          await paneRestored()
        }
        await programAnnounced(argv)
        let changed = false
        const run = appRun({
          paused: () => changed && change === 'pause',
          paneExists: () => !(changed && change === 'close'),
          resumeWorkOnRestart: () => !(changed && change === 'setting')
        })
        run.service.mintToken(PANE)
        await run.service.spawnCommitted({
          paneKey: PANE,
          ptyId: 'pty-1',
          isReattach: false,
          launches: false
        })
        // The offer has passed its checks (and the confirm) and now waits for the prompt mark.
        await new Promise((resolve) => setTimeout(resolve, 0))
        changed = true
        run.service.ingest('pty-1', '\x1b]133;A\x07$ ')
        await run.service.idle()
        expect(run.confirm).toHaveBeenCalledTimes(trustedFirst ? 0 : 1)
        expect(run.write, `${change} trusted=${trustedFirst}`).not.toHaveBeenCalled()
      }
    }
  })

  it("forgets a pane's report times with its binding, so a new shell's program is not held back", async () => {
    const { service } = appRun()
    const first = service.mintToken(PANE)
    await service.spawnCommitted({
      paneKey: PANE,
      ptyId: 'pty-1',
      isReattach: false,
      launches: false
    })
    service.ingest('pty-1', announce(first, ['pi', 'newer'], undefined, NOW_MS / 1000))
    await service.idle()
    expect(service.reportTimesHeld()).toBe(1)

    // The pane gets a fresh shell, whose program (same pid by chance) reports a little earlier time.
    const second = service.mintToken(PANE)
    await service.spawnCommitted({
      paneKey: PANE,
      ptyId: 'pty-2',
      isReattach: false,
      launches: false
    })
    service.ingest('pty-2', announce(second, ['pi', 'fresh'], undefined, NOW_MS / 1000 - 5))
    await service.idle()
    expect(service.record(PANE)?.argv).toEqual(['pi', 'fresh'])
    expect(service.reportTimesHeld()).toBe(1)
  })

  it("forgets a closed pane's report times when its binding is pruned", async () => {
    const service = new ProgramResumeService({
      path,
      nowMs: () => NOW_MS,
      runId: 'run-prune',
      platform: 'linux',
      elevated: false,
      promptWaitMs: 50
    })
    const token = service.mintToken(PANE)
    await service.spawnCommitted({
      paneKey: PANE,
      ptyId: 'pty-1',
      isReattach: false,
      launches: false
    })
    service.ingest('pty-1', announce(token, ['pi']))
    await service.idle()
    expect(service.reportTimesHeld()).toBe(1)
    service.attachHost({
      resumeWorkOnRestart: () => true,
      paused: () => false,
      paneExists: () => false,
      hasOwnResume: () => false,
      confirm: null,
      write: () => true
    })
    await service.idle()
    expect(service.reportTimesHeld()).toBe(0)
  })
})
