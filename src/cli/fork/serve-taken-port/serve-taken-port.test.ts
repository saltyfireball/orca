// BAD-2335 (FORK.md "A taken port does not stop an always-on server"): the real supervisor loop, its
// real give-up file and real processes on a throwaway port. Only the server's program is a stand-in:
// it binds the port as the real one does and ends with the code the real one ends with.
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SERVE_PORT_TAKEN_EXIT_CODE } from '#shared/fork/serve-port-taken'
import { superviseServeService } from '../../runtime/serve/supervision/serve-supervised-service'
import { readServeSupervisorBrake } from '../../runtime/serve/supervision/serve-supervisor-brake'
import { createServePortWaiter, describeServePortWait, readServePortWait } from './serve-port-wait'

const HOST = '127.0.0.1'
const LISTEN = `
const [port, taken] = process.argv.slice(1).map(Number);
require('node:net').createServer().on('error', (e) => process.exit(e.code === 'EADDRINUSE' ? taken : 1))
  .listen(port, '${HOST}', () => process.stdout.write('up'));
`

let userDataPath: string
let port: number
let stop = (): void => {}
const children: ChildProcess[] = []

function listen(takenCode: number): ChildProcess {
  const child = spawn(process.execPath, ['-e', LISTEN, String(port), String(takenCode)], {
    stdio: ['ignore', 'pipe', 'inherit']
  })
  children.push(child)
  return child
}

async function end(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) {
    const gone = once(child, 'exit')
    child.kill('SIGKILL')
    await gone
  }
}

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-taken-port-'))
  const free = createServer().listen(0, HOST)
  await once(free, 'listening')
  const address = free.address()
  port = typeof address === 'object' && address ? address.port : 0
  await new Promise((resolve) => free.close(resolve))
})

afterEach(async () => {
  stop()
  await Promise.all(children.splice(0).map(end))
  rmSync(userDataPath, { recursive: true, force: true })
})

function supervise(takenCode: number) {
  const log: string[] = []
  const starts: ChildProcess[] = []
  let waitedMs = 0
  const stopped = superviseServeService({
    userDataPath,
    executable: process.execPath,
    force: false,
    runOnce: async () => {
      const child = listen(takenCode)
      starts.push(child)
      const [code] = await once(child, 'exit')
      return typeof code === 'number' ? code : 0
    },
    portWaiter: createServePortWaiter({ userDataPath, port: String(port), bind: HOST }),
    readInstallEvidence: async () => ({ kind: 'clear' }),
    buildIdentity: () => 'build',
    random: () => 0,
    log: (line) => void log.push(line),
    // A second passes in 10 ms.
    setTimer: (callback, ms) => {
      const timer = setTimeout(() => {
        waitedMs += ms
        callback()
      }, ms / 100)
      return () => clearTimeout(timer)
    },
    onStopSignal: (listener) => {
      stop = listener
      return () => {}
    }
  })
  return { log, starts, stopped, waited: () => waitedMs }
}

describe.skipIf(process.platform === 'win32')('a supervised server whose port is taken', () => {
  it('waits for the port, names its holder, and starts by itself once it is free', async () => {
    const holder = listen(1)
    await once(holder.stdout!, 'data')
    const { log, starts, stopped, waited } = supervise(SERVE_PORT_TAKEN_EXIT_CODE)

    await vi.waitFor(
      async () => expect(await readServePortWait(userDataPath)).not.toBeNull(),
      5_000
    )
    const wait = await readServePortWait(userDataPath)
    expect(wait).toMatchObject({ port, holder: { pid: holder.pid } })
    expect(describeServePortWait(wait!)).toContain(`port ${port}`)
    expect(log[0]).toContain(`Port ${port} is taken by`)
    expect(log[0]).toContain(`(pid ${holder.pid})`)

    // Far past the 31 s in which six failed starts stopped the server for good.
    await vi.waitFor(() => expect(waited()).toBeGreaterThan(120_000), 5_000)
    expect(readServeSupervisorBrake(userDataPath)).toBeNull()
    expect(starts).toHaveLength(1)

    await end(holder)
    await vi.waitFor(() => expect(starts).toHaveLength(2), 5_000)
    await once(starts[1].stdout!, 'data')
    expect(await readServePortWait(userDataPath)).toBeNull()

    stop()
    await end(starts[1])
    expect(await stopped).toBe(0)
  })

  it('still stops after six starts that failed for another reason', async () => {
    const holder = listen(1)
    await once(holder.stdout!, 'data')
    const { log, starts, stopped } = supervise(1)
    expect(await stopped).toBe(0)
    expect(starts).toHaveLength(6)
    expect(readServeSupervisorBrake(userDataPath)?.gaveUp?.reason).toContain('failed 6 times')
    expect(log.join('\n')).not.toContain('is taken by')
  })
})
