// BAD-1652: the usage ledger's batched saves are written off the main thread; only the quit flush
// is synchronous. A save still on its way when the quit flush writes never lands after it, and a
// save that answers is on disk.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { holdForkSecureWritesForTests } from '../secure-write/fork-secure-write'
import { LedgerFileWriter } from './usage-ledger-file'
import type { UsageLedgerData } from './usage-ledger-model'

let dir = ''
let path = ''

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the writer only serializes it.
const ledger = (marker: string): UsageLedgerData => ({ marker }) as unknown as UsageLedgerData

function onDisk(): unknown {
  return JSON.parse(readFileSync(path, 'utf8'))
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'usage-ledger-file-'))
  path = join(dir, 'fork-usage-ledger.json')
})

afterEach(() => {
  holdForkSecureWritesForTests(null)
  rmSync(dir, { recursive: true, force: true })
})

it('saves once per quiet spell, off the main thread, and a save answers once it is on disk', async () => {
  let data = ledger('first')
  const writer = new LedgerFileWriter(path, () => data, 20)
  writer.schedule()
  writer.schedule()
  await vi.waitFor(() => expect(onDisk()).toEqual({ marker: 'first' }))
  data = ledger('cleared')
  await writer.saveNow()
  expect(onDisk()).toEqual({ marker: 'cleared' })
  expect(readdirSync(dir)).toEqual(['fork-usage-ledger.json'])
})

it('writes at quit what is waiting, and a save still on its way never lands after it', async () => {
  let data = ledger('older')
  const writer = new LedgerFileWriter(path, () => data, 60_000)
  const landing = Promise.withResolvers<void>()
  holdForkSecureWritesForTests(() => landing.promise)
  const saving = writer.saveNow()
  data = ledger('at quit')
  writer.flush()
  expect(onDisk()).toEqual({ marker: 'at quit' })
  landing.resolve()
  await saving
  expect(onDisk()).toEqual({ marker: 'at quit' })
  expect(readdirSync(dir)).toEqual(['fork-usage-ledger.json'])
  // After the quit nothing more is saved.
  data = ledger('after quit')
  writer.schedule()
  await writer.saveNow()
  expect(onDisk()).toEqual({ marker: 'at quit' })
})

it('writes nothing at quit when every change is on disk', async () => {
  const writer = new LedgerFileWriter(path, () => ledger('saved'), 60_000)
  await writer.saveNow()
  rmSync(path)
  writer.flush()
  expect(readdirSync(dir)).toEqual([])
})
