// BAD-1652: the fork's secret files are written with fs/promises only: staged beside the target,
// user-only before any contents land, renamed into place; a failed write leaves the target as it was.
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '../../../shared/secure-storage/windows-security-addon'
import { writeForkSecureFile, writeForkSecureJson } from './fork-secure-write'

let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fork-secure-write-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('on POSIX', () => {
  it('writes a user-only file in a user-only folder, leaving no staged file', async () => {
    const target = join(dir, 'secrets', 'fork-secret.json')
    expect(await writeForkSecureJson(target, { version: 1, secret: 'not-a-real-secret' })).toBe(
      true
    )
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
      version: 1,
      secret: 'not-a-real-secret'
    })
    expect(statSync(target).mode & 0o777).toBe(0o600)
    expect(statSync(join(dir, 'secrets')).mode & 0o777).toBe(0o700)
    expect(readdirSync(join(dir, 'secrets'))).toEqual(['fork-secret.json'])
  })

  it('replaces the file whole, and a write that fails leaves it as it was', async () => {
    const target = join(dir, 'fork-secret.json')
    await writeForkSecureFile(target, 'first', { durable: true })
    await writeForkSecureFile(target, 'second', { durable: true })
    expect(readFileSync(target, 'utf8')).toBe('second')
    // A folder where the file goes: the rename fails, the staged file goes, nothing is published.
    const blocked = join(dir, 'blocked')
    mkdirSync(join(blocked, 'inside'), { recursive: true })
    await expect(writeForkSecureFile(blocked, 'third')).rejects.toThrow()
    expect(readdirSync(dir).sort()).toEqual(['blocked', 'fork-secret.json'])
    expect(readFileSync(target, 'utf8')).toBe('second')
  })
})

describe('on Windows without the security addon', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    setWindowsSecurityForTests(null)
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    resetWindowsSecurityLoadForTests()
  })

  it('publishes nothing for an owner-only write, and says so', async () => {
    const target = join(dir, 'fork-secret.json')
    expect(await writeForkSecureFile(target, 'secret', { ownerOnly: true })).toBe(false)
    expect(readdirSync(dir)).toEqual([])
  })

  it('publishes a plain write as upstream does, answering that it is not restricted', async () => {
    const target = join(dir, 'fork-secret.json')
    writeFileSync(target, 'old')
    expect(await writeForkSecureFile(target, 'new')).toBe(false)
    expect(readFileSync(target, 'utf8')).toBe('new')
    expect(readdirSync(dir)).toEqual(['fork-secret.json'])
  })
})
