import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProgramResumeService } from './program-resume-service'
import { programResumeContent } from './program-resume-content'
import type { ProgramResumeHost } from './program-resume-types'
import { PROGRAM_RESUME_MAX_LINE_BYTES } from './program-resume-command'

const PANE = 'tab-1:leaf-1'
const OTHER_PANE = 'tab-2:leaf-2'
const NOW_MS = 1_795_543_200_000

let dir: string
let path: string
let bin: string
let runs = 0

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'program-resume-'))
  path = join(dir, 'fork-program-resume.json')
  bin = join(dir, 'bin')
  await mkdir(bin)
  for (const name of ['pi', 'crush', 'hermes']) {
    await program(join(bin, name), `#!/bin/sh\necho ${name}\n`)
  }
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function program(file: string, text: string | Buffer): Promise<void> {
  await writeFile(file, text)
  await chmod(file, 0o755)
}

const content = (executable: string, cwd: string | null): Promise<string | null> =>
  programResumeContent(executable, cwd, {
    searchPath: async () => bin,
    workspaceRoots: () => [join(dir, 'work')]
  })

/** One app run: a new service over the same file, as after a restart. */
function appRun(host: Partial<ProgramResumeHost> = {}) {
  const service = new ProgramResumeService({
    path,
    nowMs: () => NOW_MS,
    runId: `run-${++runs}`,
    platform: 'linux',
    elevated: false,
    promptWaitMs: 50,
    content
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

  it('runs nothing for a closed pane, with the setting off or with Orca resuming its agent', async () => {
    for (const [host, launches] of [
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

  it('holds the offer while Pause all is on, before or during the confirm, and makes it once released', async () => {
    for (const during of [false, true]) {
      const flag = during ? '--during' : '--before'
      await programAnnounced(['crush', flag])
      let paused = !during
      let release = (): void => undefined
      const confirm = vi.fn(async () => {
        paused = true
        return true
      })
      const run = await paneRestored({
        paused: () => paused,
        confirm,
        onPauseAllReleased: (listener) => {
          release = listener
          return () => undefined
        }
      })
      expect(run.write).not.toHaveBeenCalled()
      expect(run.service.record(PANE)?.heldByPause).toBe(true)
      paused = false
      confirm.mockImplementation(async () => true)
      release()
      run.service.ingest('pty-1', '\x1b]133;A\x07$ ')
      await run.service.idle()
      expect(run.write).toHaveBeenCalledWith('pty-1', `command crush ${flag}\r`)
      expect(run.service.record(PANE)).toBeUndefined()
    }
  })

  it('keeps a held command over a restart under Pause all, also when its shell is reattached', async () => {
    await programAnnounced(['crush', '--session', 'abc'])
    await paneRestored({ paused: () => true })
    const kept = await paneRestored({ paused: () => true })
    expect(kept.service.record(PANE)?.heldByPause).toBe(true)

    const reattached = appRun()
    await reattached.service.spawnCommitted({
      paneKey: PANE,
      ptyId: 'pty-1',
      isReattach: true,
      launches: false
    })
    reattached.service.ingest('pty-1', '\x1b]133;A\x07$ ')
    await reattached.service.idle()
    expect(reattached.write).toHaveBeenCalledWith('pty-1', 'command crush --session abc\r')
  })

  it('drops a held command when the pane reports a new one before Pause all is released', async () => {
    await programAnnounced(['crush', '--session', 'abc'])
    let release = (): void => undefined
    const run = appRun({
      paused: () => true,
      onPauseAllReleased: (listener) => {
        release = listener
        return () => undefined
      }
    })
    const token = run.service.mintToken(PANE)
    await run.service.spawnCommitted({
      paneKey: PANE,
      ptyId: 'pty-1',
      isReattach: false,
      launches: false
    })
    await run.service.idle()
    run.service.ingest('pty-1', announce(token, ['crush', '--session', 'new']))
    await run.service.idle()
    release()
    await run.service.idle()
    expect(run.confirm).not.toHaveBeenCalled()
    expect(run.service.record(PANE)?.argv).toEqual(['crush', '--session', 'new'])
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
      [['pi', '--model', 'big', '--session', 'one'], '/work/a'],
      [['pi', '--session', 'one', '--yolo'], '/work/a'],
      [['pi', '--session', '../other/one'], '/work/a'],
      [['/opt/other/pi', '--session', 'one'], '/work/a'],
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

  it('does not ask again for a new session of a command a person said yes to', async () => {
    const first = '5f0c1a2b-3d4e-4f50-8a6b-7c8d9e0f1a2b'
    await programAnnounced(['pi', '--session', first, '--model', 'big'], '/work/a')
    expect((await paneRestored()).confirm).toHaveBeenCalledTimes(1)
    for (const argv of [
      ['pi', '--session', 'a7c3e9f1-0b2d-4e6f-8a1c-3e5f7a9b1c2d', '--model', 'big'],
      ['pi', '--session', 'chat-2026-12-01', '--model', 'big'],
      ['pi', '--session=a7c3e9f1-0b2d-4e6f-8a1c-3e5f7a9b1c2d', '--model', 'big']
    ]) {
      if (argv[1].includes('=')) {
        await programAnnounced(['pi', `--session=${first}`, '--model', 'big'], '/work/a')
        await paneRestored()
      }
      await programAnnounced(argv, '/work/a')
      const run = await paneRestored({ confirm: vi.fn(async () => false) })
      expect(run.confirm, argv.join(' ')).not.toHaveBeenCalled()
      expect(run.write, argv.join(' ')).toHaveBeenCalledTimes(1)
    }
  })

  it('names the pane in the offer', async () => {
    await programAnnounced(['pi'])
    const run = await paneRestored({ describePane: () => 'demo-shop - Terminal 2' })
    expect(run.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ pane: 'demo-shop - Terminal 2' })
    )
  })

  it('asks again for an executable trusted by name alone in an older file', async () => {
    await programAnnounced(['pi'])
    const saved = JSON.parse(await readFile(path, 'utf8'))
    await writeFile(path, JSON.stringify({ ...saved, trusted: ['pi'] }))
    const run = await paneRestored({ confirm: vi.fn(async () => false) })
    expect(run.confirm).toHaveBeenCalledTimes(1)
    expect(run.write).not.toHaveBeenCalled()
  })

  it('asks again when the file behind the program changed, however it is reached', async () => {
    const work = join(dir, 'work')
    await mkdir(work)
    const elf = (text: string) => Buffer.from(`\x7fELF${text}`, 'latin1')
    const script = join(work, 'agent.sh')
    const target = join(dir, 'cli.js')
    await program(target, '#!/usr/bin/env node\n1\n')
    await symlink(target, join(bin, 'linked'))
    const cases: [string[], string, string, string | Buffer, string | Buffer, boolean][] = [
      [[script], work, script, '#!/bin/sh\n1\n', '#!/bin/sh\n2\n', true],
      // A symlink on PATH: its target is what runs.
      [['linked'], work, target, '#!/usr/bin/env node\n1\n', '#!/usr/bin/env node\n2\n', true],
      [[join(work, 'built')], work, join(work, 'built'), elf('one'), elf('two'), true],
      // A native binary outside every workspace is not read, until a script takes its place.
      [['tool'], work, join(bin, 'tool'), elf('one'), elf('two'), false],
      [['tool', 'x'], work, join(bin, 'tool'), elf('one'), '#!/bin/sh\n', true]
    ]
    for (const [argv, cwd, file, before, after, asks] of cases) {
      const label = argv.join(' ')
      await program(file, before)
      await programAnnounced(argv, cwd)
      expect((await paneRestored()).confirm, label).toHaveBeenCalledTimes(1)
      await programAnnounced(argv, cwd)
      expect((await paneRestored()).confirm, label).not.toHaveBeenCalled()

      await program(file, after)
      await programAnnounced(argv, cwd)
      const run = await paneRestored({ confirm: vi.fn(async () => !asks) })
      expect(run.confirm, label).toHaveBeenCalledTimes(asks ? 1 : 0)
      expect(run.write, label).toHaveBeenCalledTimes(asks ? 0 : 1)
    }
  })

  // BAD-2125
  it('never remembers a yes for a program that runs a file named in its arguments', async () => {
    const work = join(dir, 'work')
    await mkdir(work)
    const elf = Buffer.from('\x7fELF', 'latin1')
    const runners: [string[], string][] = [
      [['uv', 'run', 'x.py'], 'x.py'],
      [['make', 'resume'], 'Makefile'],
      [['npx', 'agent'], 'package.json'],
      [['tsx', 'agent.ts'], 'agent.ts'],
      [['go1.22', 'run', 'main.go'], 'main.go'],
      [['just.exe', 'resume'], 'justfile'],
      [[join(bin, 'gmake-4.4'), 'resume'], 'Makefile']
    ]
    for (const [argv, file] of runners) {
      const label = argv.join(' ')
      await program(argv[0].startsWith('/') ? argv[0] : join(bin, argv[0]), elf)
      for (const text of ['one', 'two']) {
        await writeFile(join(work, file), text)
        await programAnnounced(argv, work)
        const run = await paneRestored()
        expect(run.confirm, label).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ remembers: false })
        )
        expect(run.write, label).toHaveBeenCalledTimes(1)
      }
    }
    // Another name for the same runner.
    await symlink(join(bin, 'make'), join(bin, 'agent'))
    for (const _ of [1, 2]) {
      await programAnnounced(['agent', 'resume'], work)
      expect((await paneRestored()).confirm).toHaveBeenCalledTimes(1)
    }
  })

  it('no longer counts a yes an earlier version saved for a runner', async () => {
    await program(join(bin, 'uv'), Buffer.from('\x7fELF', 'latin1'))
    await program(join(bin, 'crush'), Buffer.from('\x7fELF', 'latin1'))
    for (const [name, asks] of [
      ['crush', 0],
      ['uv', 1]
    ] as const) {
      await programAnnounced([name])
      const saved = JSON.parse(await readFile(path, 'utf8'))
      const argsSha256 = createHash('sha256').update('[]').digest('hex')
      const yes = { executable: name, argsSha256, cwd: null, content: 'native' }
      await writeFile(path, JSON.stringify({ ...saved, trusted: [yes] }))
      expect((await paneRestored()).confirm, name).toHaveBeenCalledTimes(asks)
    }
  })

  it('asks every time for a program it cannot read', async () => {
    for (const time of [1, 2]) {
      await programAnnounced(['nowhere'])
      expect((await paneRestored()).confirm, String(time)).toHaveBeenCalledTimes(1)
    }
  })

  it('asks again when the file changes while the yes or the prompt is waited for', async () => {
    await programAnnounced(['pi'])
    let asked = 0
    const run = await paneRestored({
      confirm: async () => {
        asked += 1
        if (asked === 1) {
          await program(join(bin, 'pi'), '#!/bin/sh\necho other\n')
        }
        return asked === 1
      }
    })
    expect(asked).toBe(2)
    expect(run.write).not.toHaveBeenCalled()
  })

  it('never offers a shell, an interpreter, a wrapper, a builtin or a keyword', async () => {
    for (const argv of [
      ['bash', '-c', 'echo hi'],
      ['/bin/zsh'],
      ['/usr/bin/python3', 'agent.py'],
      ['python3.12', '-m', 'agent'],
      ['Python3.13t', 'agent.py'],
      ['node.exe', 'agent.js'],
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
      promptWaitMs: 50,
      content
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
