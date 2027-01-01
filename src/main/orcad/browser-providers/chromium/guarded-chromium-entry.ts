// BAD-2385: what agent-browser starts as "Chromium" on a server. It starts the real one, which stays
// in this process group so the helper's kill still ends both, and names the relay as its DevTools port.
import { mkdir, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { spawnProcess } from '@orca/process-host'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { reserveLoopbackPort } from '../electron/loopback-port-reservation'
import { startGuardedChromiumRelay } from './guarded-chromium-relay'

const POLL_MS = 20
const PORT_SWITCH = '--remote-debugging-port='
const DATA_SWITCH = '--user-data-dir='
const Version = lazyZodSchema(() => z.object({ webSocketDebuggerUrl: z.string() }))

async function devToolsUrl(port: number): Promise<string> {
  for (;;) {
    try {
      const reply = await fetch(`http://127.0.0.1:${port}/json/version`)
      return Version.parse(await reply.json()).webSocketDebuggerUrl
    } catch {
      // Still starting. The helper ends this process when it takes too long.
      await delay(POLL_MS)
    }
  }
}

async function main([executable, ...args]: string[]): Promise<void> {
  const userDataDir = args.find((arg) => arg.startsWith(DATA_SWITCH))?.slice(DATA_SWITCH.length)
  if (!executable || !userDataDir) {
    throw new Error('The guarded browser needs a program and a --user-data-dir.')
  }
  // The helper polls this file for the port, and some Chromium builds write their own there first. A
  // folder of that name stops that write, and the helper reads nothing until the relay's is in place.
  const file = join(userDataDir, 'DevToolsActivePort')
  await rm(file, { recursive: true, force: true })
  await mkdir(file, { recursive: true })
  const port = await reserveLoopbackPort()
  const { BUN_BE_BUN: _runtime, ...env } = process.env
  const chromium = spawnProcess({
    program: executable,
    args: [...args.filter((arg) => !arg.startsWith(PORT_SWITCH)), `${PORT_SWITCH}${port}`],
    env,
    stdio: ['ignore', 'ignore', 'inherit']
  })
  chromium.once('error', (error) => {
    console.error(error.message)
    process.exit(1)
  })
  chromium.once('exit', (code) => {
    void rm(file, { recursive: true, force: true }).finally(() => process.exit(code ?? 1))
  })
  const relay = await startGuardedChromiumRelay(await devToolsUrl(port))
  await writeFile(`${file}.orca`, `${relay.port}\n${relay.path}`, { mode: 0o600 })
  await rmdir(file)
  // Renamed, so the helper never reads half of it.
  await rename(`${file}.orca`, file)
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
