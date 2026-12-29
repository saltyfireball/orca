// BAD-1477: git Orca runs by itself never starts a program a checkout's own .git/config names.
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gitExecFileAsync } from './git-exec-file'
import { readStatusPorcelain } from '../source-control/status/status-porcelain-stream'
import { gitFetch } from '../remotes/remote'
import { RuntimeRemoteFetchController } from '../../runtime/repositories/runtime-remote-fetch-controller'
import { readBranchChangesForNaming } from '../../agent-hooks/first-work/first-work-branch-changes'
import { appLostWorkGit } from '../../fork/lost-work/lost-work-app-git'
import {
  forkSnapshotBeforeWorktreeRemoval,
  installForkWorktreeSnapshots
} from '../../fork/worktree-snapshots/worktree-snapshot-service'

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

    const read = await readStatusPorcelain(dir, {}, 1000, [])
    expect(read.error).toBeUndefined()
    expect(read.parser).toBeDefined()
    await gitExecFileAsync(['status', '--porcelain=v2'], { cwd: dir, env })
    await gitExecFileAsync(['diff', '--name-only'], { cwd: dir, env })
    await gitExecFileAsync(['check-ignore', '-q', 'edited.txt'], { cwd: dir, env }).catch(() => {})
    await gitExecFileAsync(['ls-files', '--modified'], { cwd: dir, env })
    await appLostWorkGit('branch-clashes')(['status', '--porcelain', '-z'], { cwd: dir })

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

describe.skipIf(!posix)('core.fsmonitor and the snapshot before a removal (BAD-1586)', () => {
  afterEach(() => {
    installForkWorktreeSnapshots({ getSettings: () => ({ forkWorktreeSnapshots: false }) })
  })

  it('runs on a plain git add with a temporary index, so the check below means something', () => {
    const { script, marker } = markerScript('fsmonitor-add-control')
    git(['config', 'core.fsmonitor', script])
    execFileSync('git', ['add', '-A', '--', '.'], {
      cwd: dir,
      env: { ...env, GIT_INDEX_FILE: join(dir, 'scratch-index') }
    })
    expect(existsSync(marker)).toBe(true)
  })

  it('is not run by the snapshot worker cleanup takes before it removes a workspace', async () => {
    const { script, marker } = markerScript('fsmonitor-snapshot')
    git(['config', 'core.fsmonitor', script])
    installForkWorktreeSnapshots({ getSettings: () => ({}) })
    const previous = {
      home: process.env.GIT_CONFIG_GLOBAL,
      nosystem: process.env.GIT_CONFIG_NOSYSTEM
    }
    process.env.GIT_CONFIG_GLOBAL = globalConfig
    process.env.GIT_CONFIG_NOSYSTEM = '1'
    try {
      await forkSnapshotBeforeWorktreeRemoval(dir, dir, false)
    } finally {
      restoreEnv('GIT_CONFIG_GLOBAL', previous.home)
      restoreEnv('GIT_CONFIG_NOSYSTEM', previous.nosystem)
    }
    expect(git(['for-each-ref', '--format=%(refname)', 'refs/orca/snapshots/'])).not.toBe('')
    expect(existsSync(marker)).toBe(false)
  })
})

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key]
  } else {
    process.env[key] = value
  }
}

describe.skipIf(!posix)(
  'credential.helper, core.gitProxy and uploadpack in a checkout (BAD-1586)',
  () => {
    it('a repository credential.helper is not run by an automatic http fetch; the global one is', async () => {
      const local = markerScript('local-credential')
      const global = markerScript('global-credential')
      const fake = await fakeCredentialServer()
      try {
        git(['remote', 'add', 'origin', `${fake.url}/team/project.git`])
        git(['config', '--add', 'credential.helper', local.script])
        git(['config', '--add', `credential.${fake.url}.helper`, local.script])
        git(['config', '--file', globalConfig, 'credential.helper', global.script])
        await expect(
          gitExecFileAsync(['fetch', 'origin'], { cwd: dir, env, unattendedNetwork: true })
        ).rejects.toThrow()
      } finally {
        fake.close()
      }
      expect(existsSync(local.marker)).toBe(false)
      expect(existsSync(global.marker)).toBe(true)
    })

    it('a repository credential.helper is still run by a fetch a person starts', async () => {
      const local = markerScript('local-credential')
      const fake = await fakeCredentialServer()
      try {
        git(['remote', 'add', 'origin', `${fake.url}/team/project.git`])
        git(['config', 'credential.helper', local.script])
        await expect(gitExecFileAsync(['fetch', 'origin'], { cwd: dir, env })).rejects.toThrow()
      } finally {
        fake.close()
      }
      expect(existsSync(local.marker)).toBe(true)
    })

    it('a repository core.gitProxy is not run by an automatic git:// fetch; a person still gets it', async () => {
      git(['remote', 'add', 'origin', 'git://example.invalid/team/project.git'])
      const local = markerScript('local-proxy')
      git(['config', 'core.gitProxy', local.script])

      await expect(
        gitExecFileAsync(['fetch', 'origin'], { cwd: dir, env, unattendedNetwork: true })
      ).rejects.toThrow()
      expect(existsSync(local.marker)).toBe(false)

      await expect(gitExecFileAsync(['fetch', 'origin'], { cwd: dir, env })).rejects.toThrow()
      expect(existsSync(local.marker)).toBe(true)
    })

    it('a repository remote uploadpack refuses an automatic fetch from a local path; a person still gets it', async () => {
      const upstream = join(dir, 'upstream.git')
      execFileSync('git', ['clone', '-q', '--bare', dir, upstream], { env })
      git(['remote', 'add', 'origin', upstream])
      const local = markerScript('local-uploadpack')
      git(['config', 'remote.origin.uploadpack', local.script])

      await expect(
        gitExecFileAsync(['fetch', 'origin'], { cwd: dir, env, unattendedNetwork: true })
      ).rejects.toThrow(/remote\.origin\.uploadpack/)
      expect(existsSync(local.marker)).toBe(false)

      await expect(gitExecFileAsync(['fetch', 'origin'], { cwd: dir, env })).rejects.toThrow()
      expect(existsSync(local.marker)).toBe(true)
    })
  }
)

describe.skipIf(!posix)('the ext:: transport a checkout allows (BAD-1586)', () => {
  it('is never run by an automatic fetch; a person still gets it', async () => {
    const marker = join(dir, 'ext.marker')
    git(['config', 'protocol.ext.allow', 'always'])
    git(['remote', 'add', 'origin', `ext::sh -c touch% ${marker}`])

    await expect(
      gitExecFileAsync(['fetch', 'origin'], { cwd: dir, env, unattendedNetwork: true })
    ).rejects.toThrow()
    expect(existsSync(marker)).toBe(false)

    await expect(gitExecFileAsync(['fetch', 'origin'], { cwd: dir, env })).rejects.toThrow()
    expect(existsSync(marker)).toBe(true)
  })
})

// An http server that answers every request with 401, so git asks its credential helpers.
async function fakeCredentialServer(): Promise<{ url: string; close: () => void }> {
  const server = createServer((_request, response) => {
    response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' })
    response.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return { url: `http://127.0.0.1:${port}`, close: () => server.close() }
}

describe.skipIf(!posix)('hooks and a fetch (BAD-2199)', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('run in none that Orca starts by itself, and in one a person starts', async () => {
    vi.stubEnv('GIT_CONFIG_GLOBAL', globalConfig)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    const marker = join(dir, 'hook.marker')
    git(['init', '-q', '--bare', 'remote.git'])
    git(['remote', 'add', 'origin', join(dir, 'remote.git')])
    git(['push', '-q', 'origin', 'main'])
    git(['update-ref', '-d', 'refs/remotes/origin/main'])
    const hook = join(dir, '.git', 'hooks', 'reference-transaction')
    mkdirSync(join(dir, '.git', 'hooks'), { recursive: true })
    writeFileSync(hook, `#!/bin/sh\necho folder >> "${marker}"\n`)
    chmodSync(hook, 0o755)
    // Git before 2.54 does not know hooks named in the config.
    git(['config', 'hook.with.dot.event', 'reference-transaction'])
    git(['config', 'hook.with.dot.command', `echo config >> "${marker}"`])
    const known = () => git(['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/main'])

    expect(await new RuntimeRemoteFetchController().getOrStartRemoteFetch(dir, 'origin')).toEqual({
      ok: true
    })
    expect(known()).toBe('refs/remotes/origin/main')
    expect(existsSync(marker)).toBe(false)

    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'update-ref', '-d', known()], {
      cwd: dir,
      env: {
        ...env,
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'hook.with.dot.enabled',
        GIT_CONFIG_VALUE_0: 'false'
      }
    })
    const base = {
      remote: 'origin',
      branch: 'main',
      ref: 'refs/remotes/origin/main',
      base: 'origin/main'
    }
    expect(
      await new RuntimeRemoteFetchController().getOrStartRemoteTrackingBaseRefresh(dir, base)
    ).toEqual({ ok: true })
    expect(known()).toBe('refs/remotes/origin/main')
    expect(existsSync(marker)).toBe(false)

    git(['--git-dir=remote.git', 'branch', 'other', 'main'])
    await gitFetch(dir)
    expect(existsSync(marker)).toBe(true)
  })
})

describe('a diff Orca reads and the index (BAD-2212)', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('is never saved to, and a name list still leaves out files that were only touched', async () => {
    vi.stubEnv('GIT_CONFIG_GLOBAL', globalConfig)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    writeFileSync(join(dir, 'touched.txt'), 'same\n')
    git(['add', 'touched.txt', 'edited.txt'])
    // Only a file HEAD holds is refreshed.
    git(['-c', 'user.name=Test', '-c', 'user.email=t@example.com', 'commit', '-qm', 'files'])
    writeFileSync(join(dir, 'edited.txt'), 'changed\n')
    let day = 1
    const touch = () => {
      const at = new Date(Date.UTC(2026, 0, (day += 1)))
      utimesSync(join(dir, 'touched.txt'), at, at)
    }
    const index = () => {
      const { ino, mtimeNs } = statSync(join(dir, '.git', 'index'), { bigint: true })
      return `${ino} ${mtimeNs}`
    }

    touch()
    const before = index()
    const named = await readBranchChangesForNaming({
      cwd: dir,
      baseRef: undefined,
      signal: new AbortController().signal,
      deadlineAt: Number.POSITIVE_INFINITY
    })
    expect(named).toMatchObject({ kind: 'changes' })
    expect(index()).toBe(before)
    const lostWork = await appLostWorkGit('lost-work')(['diff', '--binary', 'HEAD'], { cwd: dir })
    expect(lostWork).toContain('+changed')
    expect(index()).toBe(before)

    const { stdout } = await gitExecFileAsync(['diff', '--name-only'], { cwd: dir })
    expect(stdout.trim()).toBe('edited.txt')

    touch()
    const control = index()
    git(['diff', '--stat'])
    expect(index()).not.toBe(control)
  })
})
