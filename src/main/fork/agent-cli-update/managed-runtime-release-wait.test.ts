// BAD-1865: Orca's own copy of an agent CLI that follows its latest release updates itself only a
// day after this host first saw the release, like the copy the person installed (BAD-1817). The
// real installation, auto updater and first-seen record in a temp data folder, with a fake clock;
// only the release lookup and the download are stand-ins.
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ManagedRuntimeInstallation } from '../../node-runtime/managed-runtime-installation'
import {
  writeRuntimeReleaseReceipt,
  type ManagedRuntime,
  type ManagedRuntimePin
} from '../../node-runtime/managed-runtime-release'
import { forkManagedRuntimeLedgerFile } from './managed-runtime-release-wait'

const HOUR = 3_600_000
const T0 = Date.UTC(2026, 11, 14, 9)
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

function release(version: string): { pin: ManagedRuntimePin; bytes: Buffer } {
  const bytes = Buffer.from(`#!/bin/sh\n# cli ${version}\n`)
  return {
    bytes,
    pin: {
      version,
      url: `https://downloads.invalid/cli-${version}`,
      archiveSha256: sha256(bytes),
      archiveBytes: bytes.length,
      format: 'file',
      members: [{ path: 'cli', sha256: sha256(bytes), bytes: bytes.length }]
    }
  }
}

const OLD = release('2.1.7')
const NEW = release('2.1.8')
const NEWER = release('2.1.9')

let data: string
let root: string
let latest: { pin: ManagedRuntimePin; bytes: Buffer }

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
  data = await mkdtemp(join(tmpdir(), 'fork-managed-wait-'))
  root = join(data, 'agent-runtimes', 'cli')
  await mkdir(join(data, 'agent-runtimes'), { recursive: true })
  // Recording began in an earlier boot, so no older Orca's processes remain.
  await writeFile(
    join(data, 'agent-runtimes', '.release-users-baseline.json'),
    JSON.stringify({ boot: { id: 'earlier-boot', startedAt: 0, uptimeMs: 0 }, releases: [] })
  )
  const folder = join(root, OLD.pin.version)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'cli'), OLD.bytes)
  await chmod(join(folder, 'cli'), 0o755)
  await writeRuntimeReleaseReceipt(folder, OLD.pin)
  latest = NEW
})

afterEach(async () => {
  vi.useRealTimers()
  await rm(data, { recursive: true, force: true })
})

/** A copy that follows its latest release, as Orca's Claude, Codex and other CLI copies do. */
function followsLatest(): ManagedRuntime {
  let known: ManagedRuntimePin | null = null
  return {
    label: 'Example CLI',
    root: (dataDirectory) => join(dataDirectory, 'agent-runtimes', 'cli'),
    pin: () => known,
    refreshPin: async () => {
      known = latest.pin
    }
  }
}

/** A fresh installation each time: what a restarted host builds. */
function host(runtime: ManagedRuntime = followsLatest()) {
  const fetcher = vi.fn(async (url: string) => {
    const match = [OLD, NEW, NEWER].find(({ pin }) => pin.url === url)
    return new Response(new Uint8Array(match?.bytes ?? Buffer.from('missing')))
  })
  const subject = new ManagedRuntimeInstallation('example', runtime, {
    dataDirectory: data,
    program: 'cli',
    findExternal: async () => false,
    fence: (work) => work(),
    fetcher
  })
  return { subject, fetcher }
}

async function settled(subject: ManagedRuntimeInstallation) {
  await vi.waitFor(async () => {
    const phase = (await subject.status(false)).operation?.phase
    expect(['succeeded', 'failed', 'cancelled']).toContain(phase)
  })
  return subject.status(false)
}

/** One automatic check on a freshly started host: whether it began an install. */
async function check(): Promise<{ started: boolean; subject: ManagedRuntimeInstallation }> {
  const { subject } = host()
  await subject.updateIfBehind()
  const started = (await subject.status(false)).operation !== null
  if (started) {
    expect((await settled(subject)).operation?.phase).toBe('succeeded')
  }
  return { started, subject }
}

describe.skipIf(process.platform === 'win32')(
  "Orca's own agent CLI copy waits a day after this host first saw a release (BAD-1865)",
  () => {
    it('defers a new release, says when it updates, and installs it a day later', async () => {
      const first = await check()
      expect(first.started).toBe(false)
      const state = await first.subject.status()
      expect(state).toMatchObject({
        installedVersion: '2.1.7',
        version: '2.1.8',
        installedCurrent: false,
        forkWaiting: { version: '2.1.8', installAt: T0 + 24 * HOUR }
      })
      vi.setSystemTime(T0 + 23 * HOUR)
      expect((await check()).started).toBe(false)

      vi.setSystemTime(T0 + 24 * HOUR)
      const later = await check()
      expect(later.started).toBe(true)
      const after = await later.subject.status()
      expect(after).toMatchObject({ installedVersion: '2.1.8', installedCurrent: true })
      expect(after.forkWaiting).toBeUndefined()
    })

    it("installs at once on a person's Update", async () => {
      const { subject } = host()
      await subject.updateIfBehind()
      expect((await subject.status(false)).operation).toBeNull()
      subject.install()
      expect(await settled(subject)).toMatchObject({
        installedVersion: '2.1.8',
        operation: { phase: 'succeeded' }
      })
    })

    it('installs a copy kept at the version this build pins at once', async () => {
      const { subject, fetcher } = host({
        label: 'Example server',
        root: (dataDirectory) => join(dataDirectory, 'agent-runtimes', 'cli'),
        pin: () => NEW.pin,
        updatesToPin: true
      })
      await subject.updateIfBehind()
      expect(await settled(subject)).toMatchObject({ installedVersion: '2.1.8' })
      expect(fetcher).toHaveBeenCalledTimes(1)
    })

    it('never installs a release replaced within the day; the newer one waits its own day', async () => {
      expect((await check()).started).toBe(false)
      vi.setSystemTime(T0 + 12 * HOUR)
      latest = NEWER
      expect((await check()).started).toBe(false)
      vi.setSystemTime(T0 + 30 * HOUR)
      expect((await check()).started).toBe(false)
      vi.setSystemTime(T0 + 36 * HOUR)
      const { started, subject } = await check()
      expect(started).toBe(true)
      expect((await subject.status()).installedVersion).toBe('2.1.9')
      expect(
        Object.keys(JSON.parse(await readFile(forkManagedRuntimeLedgerFile(root), 'utf8')))
      ).toEqual(['2.1.9', '2.1.8'])
    })

    it('starts the wait again when the clock went back', async () => {
      await writeFile(
        forkManagedRuntimeLedgerFile(root),
        JSON.stringify({ '2.1.8': T0 + 48 * HOUR })
      )
      expect((await check()).started).toBe(false)
      vi.setSystemTime(T0 + 23 * HOUR)
      expect((await check()).started).toBe(false)
      vi.setSystemTime(T0 + 24 * HOUR)
      expect((await check()).started).toBe(true)
    })
  }
)
