import { chmod, lstat, mkdir, mkdtemp, readlink, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CliInstaller } from '../../cli/cli-installer'
import {
  CLI_ALLOW_ADMIN_ENV,
  isAdminPromptAllowed,
  lookAtMacCommandFolder,
  resolveMacCommandPath,
  selectMacPrivilegedRunner
} from './mac-command-path'

// BAD-949: a Mac that nobody is watching must never be left on an administrator password dialog.
// The installer tests below run the real CliInstaller against a real read-only folder; they skip
// when the user can write it anyway (root).
const itAsUser = process.getuid?.() === 0 || process.platform === 'win32' ? it.skip : it

let root: string
let home: string
let resources: string
let systemBin: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'fork-cli-admin-')))
  home = join(root, 'home')
  resources = join(root, 'resources')
  systemBin = join(root, 'system-bin')
  await mkdir(home, { recursive: true })
  await mkdir(join(resources, 'bin'), { recursive: true })
  await writeFile(join(resources, 'bin', 'orca'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  await mkdir(systemBin)
})

afterEach(async () => {
  await chmod(systemBin, 0o755).catch(() => undefined)
  await rm(root, { recursive: true, force: true })
})

function macInstaller(options: { defaultMacCommandPath?: string; commandPathOverride?: string }) {
  return new CliInstaller({
    platform: 'darwin',
    isPackaged: true,
    homePath: home,
    userDataPath: join(root, 'user-data'),
    resourcesPath: resources,
    execPath: join(resources, 'bin', 'orca'),
    appPath: root,
    processPathEnv: '/usr/bin',
    ...options
  })
}

describe('resolveMacCommandPath', () => {
  const base = { candidatePath: '/usr/local/bin/orca', homePath: '/home/u', env: {} }

  it('keeps the system path when the folder is writable', () => {
    expect(
      resolveMacCommandPath({ ...base, folderExists: () => true, folderWritable: () => true })
    ).toBe('/usr/local/bin/orca')
  })

  it('uses the user path when the folder is missing', () => {
    expect(resolveMacCommandPath({ ...base, folderExists: () => false })).toBe(
      '/home/u/.local/bin/orca'
    )
  })

  it('uses the user path when the folder needs an administrator password', () => {
    expect(
      resolveMacCommandPath({ ...base, folderExists: () => true, folderWritable: () => false })
    ).toBe('/home/u/.local/bin/orca')
  })

  it('keeps the system path for an owner who opted into the prompt', () => {
    expect(
      resolveMacCommandPath({
        ...base,
        env: { [CLI_ALLOW_ADMIN_ENV]: '1' },
        folderExists: () => true,
        folderWritable: () => false
      })
    ).toBe('/usr/local/bin/orca')
  })
})

describe('selectMacPrivilegedRunner', () => {
  it('refuses without the opt-in and passes the real runner with it', async () => {
    const calls: string[] = []
    const runner = async (command: string) => {
      calls.push(command)
    }
    await expect(selectMacPrivilegedRunner(runner, {})('x')).rejects.toThrow(/administrator/)
    expect(calls).toEqual([])
    expect(isAdminPromptAllowed({ [CLI_ALLOW_ADMIN_ENV]: '1' })).toBe(true)
    await selectMacPrivilegedRunner(runner, { [CLI_ALLOW_ADMIN_ENV]: '1' })('y')
    expect(calls).toEqual(['y'])
  })
})

describe('CliInstaller on macOS without an administrator password', () => {
  // BAD-1652: the folder is answered from memory and looked at again off the main thread.
  itAsUser(
    'answers the user path for a folder not looked at yet, then what the look found',
    async () => {
      const fresh = join(root, 'fresh-bin')
      await mkdir(fresh)
      const first = macInstaller({ defaultMacCommandPath: join(fresh, 'orca') })
      expect((await first.getStatus()).commandPath).toBe(join(home, '.local', 'bin', 'orca'))
      await lookAtMacCommandFolder(fresh)
      const next = macInstaller({ defaultMacCommandPath: join(fresh, 'orca') })
      expect((await next.getStatus()).commandPath).toBe(join(fresh, 'orca'))
    }
  )

  itAsUser('registers under ~/.local/bin when the system folder is read-only', async () => {
    await chmod(systemBin, 0o555)
    await lookAtMacCommandFolder(systemBin)
    const installer = macInstaller({ defaultMacCommandPath: join(systemBin, 'orca') })
    const status = await installer.install()
    const userPath = join(home, '.local', 'bin', 'orca')
    expect(status.commandPath).toBe(userPath)
    expect(status.state).toBe('installed')
    expect(await readlink(userPath)).toBe(join(resources, 'bin', 'orca'))
    await expect(lstat(join(systemBin, 'orca'))).rejects.toThrow()
  })

  itAsUser('still uses the system folder when the user can write it', async () => {
    await lookAtMacCommandFolder(systemBin)
    const installer = macInstaller({ defaultMacCommandPath: join(systemBin, 'orca') })
    const status = await installer.install()
    expect(status.commandPath).toBe(join(systemBin, 'orca'))
    expect(await readlink(join(systemBin, 'orca'))).toBe(join(resources, 'bin', 'orca'))
  })

  itAsUser('refuses, and shows no prompt, when a read-only path is forced', async () => {
    await chmod(systemBin, 0o555)
    const installer = macInstaller({ commandPathOverride: join(systemBin, 'orca') })
    await expect(installer.install()).rejects.toThrow(/administrator password/)
    await expect(lstat(join(systemBin, 'orca'))).rejects.toThrow()
  })
})
