// BAD-1477: git Orca runs by itself never starts a program a checkout's own .git/config names.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { gitExecFileAsync } from './git-exec-file'
import { gitExecFileSync } from './git-exec-file-sync'
import { readStatusPorcelain } from '../source-control/status/status-porcelain-stream'
import { appLostWorkGit } from '../../fork/lost-work/lost-work-app-git'

const posix = process.platform !== 'win32'

let dir: string
let globalConfig: string
let env: NodeJS.ProcessEnv

function git(args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', env }).trim()
}

function markerScript(name: string): { script: string; marker: string } {
  const marker = join(dir, `${name}.marker`)
  const script = join(dir, `${name}.sh`)
  writeFileSync(script, `#!/bin/sh\necho ran > "${marker}"\nexit 1\n`)
  chmodSync(script, 0o755)
  return { script, marker }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-repo-local-programs-'))
  globalConfig = join(dir, 'global.gitconfig')
  writeFileSync(globalConfig, '')
  env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_SSH_COMMAND: '',
    GIT_SSH: ''
  }
  delete env.GIT_SSH_COMMAND
  delete env.GIT_SSH
  git(['init', '-q', '-b', 'main'])
  git([
    '-c',
    'user.name=Test',
    '-c',
    'user.email=t@example.com',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'init'
  ])
  writeFileSync(join(dir, 'edited.txt'), 'x\n')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(!posix)('core.fsmonitor in a checkout', () => {
  it('runs on a plain git status, so the check below means something', () => {
    const { script, marker } = markerScript('fsmonitor-control')
    git(['config', 'core.fsmonitor', script])
    git(['status', '--porcelain'])
    expect(existsSync(marker)).toBe(true)
  })

  it('is not run by status polls, source control reads, Branch clashes or check-ignore', async () => {
    const { script, marker } = markerScript('fsmonitor')
    git(['config', 'core.fsmonitor', script])

    const read = await readStatusPorcelain(dir, {}, 1000)
    expect(read.error).toBeUndefined()
    expect(read.parser).toBeDefined()
    await gitExecFileAsync(['status', '--porcelain=v2'], { cwd: dir, env })
    await gitExecFileAsync(['diff', '--name-only'], { cwd: dir, env })
    await gitExecFileAsync(['check-ignore', '-q', 'edited.txt'], { cwd: dir, env }).catch(() => {})
    await gitExecFileAsync(['ls-files', '--modified'], { cwd: dir, env })
    await appLostWorkGit('branch-clashes')(['status', '--porcelain', '-z'], { cwd: dir })
    gitExecFileSync(['status', '--porcelain'], { cwd: dir, hostGit: true })

    expect(existsSync(marker)).toBe(false)
  })
})

describe.skipIf(!posix)('core.sshCommand in a checkout', () => {
  beforeEach(() => {
    git(['remote', 'add', 'origin', 'ssh://git@example.invalid/team/project.git'])
  })

  it('is not used by an automatic fetch, which takes the global one', async () => {
    const local = markerScript('local-ssh')
    const global = markerScript('global-ssh')
    git(['config', 'core.sshCommand', local.script])
    git(['config', '--file', globalConfig, 'core.sshCommand', global.script])

    await expect(
      gitExecFileAsync(['fetch', 'origin'], { cwd: dir, env, unattendedNetwork: true })
    ).rejects.toThrow()

    expect(existsSync(local.marker)).toBe(false)
    expect(existsSync(global.marker)).toBe(true)
  })

  it('is not used by an automatic fetch with no global one either', async () => {
    const local = markerScript('local-ssh')
    git(['config', 'core.sshCommand', local.script])

    await expect(
      gitExecFileAsync(['fetch', 'origin'], { cwd: dir, env, unattendedNetwork: true })
    ).rejects.toThrow()

    expect(existsSync(local.marker)).toBe(false)
  })

  it('is still used by a fetch a person starts', async () => {
    const local = markerScript('local-ssh')
    const global = markerScript('global-ssh')
    git(['config', 'core.sshCommand', local.script])
    git(['config', '--file', globalConfig, 'core.sshCommand', global.script])

    await expect(gitExecFileAsync(['fetch', 'origin'], { cwd: dir, env })).rejects.toThrow()

    expect(existsSync(local.marker)).toBe(true)
  })
})
