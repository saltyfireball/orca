// BAD-2335 (FORK.md "A taken port does not stop an always-on server"): the supervisor waits for the
// port instead of counting failed starts, and `orca serve service status` reads the wait from here.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { z } from 'zod'
import { standbyDelayMs } from '../../runtime/serve/supervision/serve-supervisor-brake'
import { describePortHolder, readPortHolder, type PortHolder } from './port-holder'

const CHECK_MS = 5_000
const HOLDER_CHECKS = 12
const ALL_INTERFACES = '0.0.0.0'

const recordSchema = z.object({
  port: z.number(),
  host: z.string(),
  since: z.number(),
  supervisorPid: z.number(),
  holder: z.object({ pid: z.number(), program: z.string() }).nullable()
})

export type ServePortWait = { port: number; since: number; holder: PortHolder | null }

function servePortWaitPath(userDataPath: string): string {
  return join(userDataPath, 'serve-port-wait.json')
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** The wait a running supervisor of this data folder is in, with the port's holder as it is now. */
export async function readServePortWait(userDataPath: string): Promise<ServePortWait | null> {
  let record: z.infer<typeof recordSchema>
  try {
    record = recordSchema.parse(JSON.parse(readFileSync(servePortWaitPath(userDataPath), 'utf8')))
  } catch {
    return null
  }
  // A supervisor that was killed leaves its record behind.
  if (!isAlive(record.supervisorPid)) {
    return null
  }
  const holder = (await readPortHolder(record.port, record.host)) ?? record.holder
  return { port: record.port, since: record.since, holder }
}

export function describeServePortWait(wait: ServePortWait): string {
  return `Waiting for port ${wait.port} since ${new Date(wait.since).toISOString()}: ${describePortHolder(wait.holder)} has it. The server starts by itself once the port is free.`
}

function portIsFree(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer((socket) => socket.destroy())
    // Only a taken port is waited for; the server itself reports any other problem.
    probe.once('error', (error) => resolve(!('code' in error && error.code === 'EADDRINUSE')))
    probe.listen(port, host, () => probe.close(() => resolve(true)))
  })
}

export type ServePortWaiter = {
  /** Returns when the port is free, or on a stop. */
  wait: (loop: {
    sleep: (ms: number) => Promise<void>
    stopped: () => boolean
    log: (line: string) => void
    random: () => number
  }) => Promise<void>
  /** The server ended for another reason, so the next wait starts at the short delay again. */
  reset: () => void
}

export function createServePortWaiter(options: {
  userDataPath: string
  port: string | null | undefined
  bind: string | null | undefined
}): ServePortWaiter | null {
  const port = Number(options.port)
  if (!options.port || !Number.isInteger(port) || port <= 0) {
    return null
  }
  const { userDataPath } = options
  const host = options.bind || ALL_INTERFACES
  const file = servePortWaitPath(userDataPath)
  let attempt = 0

  const record = (since: number, holder: PortHolder | null): void => {
    try {
      mkdirSync(userDataPath, { recursive: true, mode: 0o700 })
      writeFileSync(
        file,
        JSON.stringify({ port, host, since, supervisorPid: process.pid, holder }),
        {
          mode: 0o600
        }
      )
    } catch {
      // Only the status command loses it; the log has the same words.
    }
  }

  return {
    reset: () => {
      attempt = 0
    },
    wait: async ({ sleep, stopped, log, random }) => {
      const since = Date.now()
      let holder = await readPortHolder(port, host)
      record(since, holder)
      log(
        `[serve] Port ${port} is taken by ${describePortHolder(holder)}. Orca serve waits for it and starts by itself once it is free.`
      )
      try {
        // Grows only when the port looked free here and the server still could not have it.
        await sleep(standbyDelayMs(attempt++, random))
        for (let check = 1; !stopped() && !(await portIsFree(port, host)); check += 1) {
          if (check % HOLDER_CHECKS === 0) {
            const now = await readPortHolder(port, host)
            if (now?.pid !== holder?.pid) {
              holder = now
              record(since, holder)
              log(
                `[serve] Port ${port} is now taken by ${describePortHolder(holder)}; still waiting.`
              )
            }
          }
          await sleep(CHECK_MS)
        }
        if (!stopped()) {
          log(`[serve] Port ${port} is free again; starting Orca serve.`)
        }
      } finally {
        rmSync(file, { force: true })
      }
    }
  }
}
