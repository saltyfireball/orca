// BAD-2002: the blackfish-linux runners move to a system user of their own, so a job cannot read
// the owner's home, keys or gh login. The setup never stops a runner before the next one is ready
// to start, never writes the owner's home into a runner's environment and never prints the token;
// the job-started hook refuses to run a job when the runner can still see another user's home.
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const here = import.meta.dirname
const script = join(here, 'setup-runner-user.sh')
const unit = (name) => readFileSync(join(here, 'system', name), 'utf8')

const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function executable(path, body) {
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
}

// An owner home with registered runners 1 and 2, and a systemctl and getent that change nothing.
function machine() {
  const dir = tempDir('runner-user-setup-')
  const home = join(dir, 'home', 'someone')
  for (const n of [1, 2]) {
    mkdirSync(join(home, `actions-runner-blackfish-${n}`), { recursive: true })
    writeFileSync(join(home, `actions-runner-blackfish-${n}`, '.runner'), '{}')
    writeFileSync(
      join(home, `actions-runner-blackfish-${n}`, '.env'),
      'HOME=/kept/home\nACTIONS_RUNNER_HOOK_JOB_STARTED=/old/hook.sh\nBLACKFISH_RUNNER_OWNER_RUN=0\n'
    )
  }
  mkdirSync(join(home, 'actions-runner-blackfish-tools'))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  executable(join(bin, 'systemctl'), 'exit 3')
  executable(join(bin, 'getent'), 'exit 2')
  const env = {
    PATH: `${bin}:/usr/bin:/bin`,
    BLACKFISH_SETUP_OWNER_HOME: home,
    BLACKFISH_SETUP_BASE: join(dir, 'var', 'blackfish-runner'),
    BLACKFISH_SETUP_OPT: join(dir, 'opt'),
    BLACKFISH_SETUP_ETC: join(dir, 'etc')
  }
  return { dir, home, env }
}

function setup(args, env, input = '') {
  return spawnSync('bash', [script, ...args], { encoding: 'utf8', env, input })
}

describe.skipIf(process.platform !== 'linux')('setup-runner-user.sh', () => {
  it.skipIf(process.getuid?.() === 0)('refuses to change anything when not run as root', () => {
    const { env } = machine()
    const result = setup(['--owner', 'someone'], env)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('run it as root')
    expect(result.stdout).toBe('')
  })

  it("stops each owner's runner only once it is idle and starts its own-user copy right after", () => {
    const { home, env } = machine()
    const result = setup(['--dry-run', '--owner', 'someone'], env)
    expect(result.status, result.stderr).toBe(0)
    const lines = result.stdout.split('\n')
    for (const n of [1, 2]) {
      const idle = lines.indexOf(`+ wait until blackfish-linux-${n} has no job (up to 3600s)`)
      const stopOld = lines.indexOf(
        `+ systemctl --user -M someone@ disable --now blackfish-runner@${n}.service`
      )
      const startNew = lines.indexOf(`+ systemctl enable --now blackfish-runner@${n}.service`)
      const units = lines.findIndex((line) => line.startsWith('+ systemctl daemon-reload'))
      expect(idle).toBeGreaterThan(units)
      expect(stopOld).toBe(idle + 1)
      expect(startNew).toBe(stopOld + 1)
    }
    // The runner folders are copied without the job's work, home, temp folder or logs.
    expect(result.stdout).toMatch(
      /\+ rsync -a --exclude=\/_work --exclude=\/_home --exclude=\/_tmp --exclude=\/_diag .*actions-runner-blackfish-1\//
    )
    // Without a token the owner's heartbeat stays as it is.
    expect(result.stdout).not.toContain('--now blackfish-runner-heartbeat.timer')
    expect(result.stdout).toContain("the owner's heartbeat timer keeps running")
    // Nothing of the owner's home reaches a runner's environment.
    const envFile = result.stdout.split('.env (0600)\n')[1].split('\n+ ')[0]
    expect(envFile).toContain('BLACKFISH_RUNNER_ISOLATED=1')
    expect(envFile).toContain('TMPDIR=/tmp/blackfish-runner-1')
    expect(envFile).not.toContain(home)
  })

  it('moves the heartbeat only with a token of its own, which it never prints', () => {
    const { env } = machine()
    const token = `github_pat_${'A1b2'.repeat(10)}`
    const result = setup(['--dry-run', '--owner', 'someone', '--token-stdin'], env, `${token}\n`)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout + result.stderr).not.toContain(token)
    expect(result.stdout).toContain('heartbeat-token (root 0600, the token from stdin, not shown)')
    const lines = result.stdout.split('\n')
    const start = lines.indexOf('+ systemctl start blackfish-runner-heartbeat.service')
    expect(start).toBeGreaterThan(0)
    expect(lines[start + 1]).toBe('+ systemctl enable --now blackfish-runner-heartbeat.timer')
    expect(lines[start + 2]).toBe(
      '+ systemctl --user -M someone@ disable --now blackfish-runner-heartbeat.timer'
    )

    const bad = setup(['--dry-run', '--owner', 'someone', '--token-stdin'], env, 'not a token\n')
    expect(bad.status).toBe(1)
    expect(bad.stderr).toContain('does not look like a GitHub token')
    expect(bad.stdout + bad.stderr).not.toContain('not a token')
  })

  it("rolls back by stopping the own-user runners and starting the owner's again", () => {
    const { env } = machine()
    const result = setup(['--dry-run', '--owner', 'someone', '--rollback'], env)
    expect(result.status, result.stderr).toBe(0)
    const lines = result.stdout.split('\n')
    for (const n of [1, 2]) {
      const folder = `${env.BLACKFISH_SETUP_OWNER_HOME}/actions-runner-blackfish-${n}`
      const stop = lines.indexOf(`+ systemctl disable --now blackfish-runner@${n}.service`)
      const start = lines.indexOf(
        `+ systemctl --user -M someone@ enable --now blackfish-runner@${n}.service`
      )
      // BAD-2054: the owner's runner gets the hooks and the visible override before it starts.
      const hook = lines.indexOf(`+ as someone: write ${folder}/hooks/job-started.sh (0700)`)
      const envAt = lines.indexOf(`+ as someone: write ${folder}/.env (0600)`)
      expect(stop).toBeGreaterThanOrEqual(0)
      expect(hook).toBeGreaterThan(stop)
      expect(envAt).toBeGreaterThan(hook)
      expect(start).toBeGreaterThan(envAt)
      expect(lines.slice(envAt + 1, start)).toEqual([
        '    HOME=/kept/home',
        `    ACTIONS_RUNNER_HOOK_JOB_STARTED=${folder}/hooks/job-started.sh`,
        `    ACTIONS_RUNNER_HOOK_JOB_COMPLETED=${folder}/hooks/job-cleanup.sh`,
        '    BLACKFISH_RUNNER_OWNER_RUN=1'
      ])
    }
    expect(result.stdout).toContain('BLACKFISH_RUNNER_OWNER_RUN=1 in each runner')
    expect(result.stdout).not.toContain('rsync')
  })

  it("runs every command as the runner user from /, never from the caller's folder", () => {
    // sudo from the owner's home: the runner user cannot enter it, and micromamba failed there.
    const dir = tempDir('runner-user-cwd-')
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    executable(join(bin, 'runuser'), 'echo "$PWD $1 $2"')
    const result = spawnSync(
      'bash',
      ['-c', `source "${script}"; as_user mkdir -p /x; printf 'x\\n' | write_as_user 0600 /y`],
      { cwd: dir, encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin` } }
    )
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toBe('/ -u blackfish-runner\n/ -u blackfish-runner\n')
    expect(readFileSync(script, 'utf8').match(/runuser -u/g)).toHaveLength(1)
  })

  it('refuses an owner of root', () => {
    const { env } = machine()
    const result = setup(['--dry-run', '--owner', 'root'], env)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('no owner')
  })
})

describe('system units', () => {
  it('runs each runner as its own user, sees no home, and writes only its own folder', () => {
    const runner = unit('blackfish-runner@.service')
    for (const line of [
      'User=blackfish-runner',
      'ProtectHome=yes',
      'ProtectSystem=strict',
      'ReadWritePaths=/var/lib/blackfish-runner/actions-runner-blackfish-%i',
      'NoNewPrivileges=yes',
      'PrivateTmp=yes',
      'PrivateDevices=yes',
      'CapabilityBoundingSet='
    ]) {
      expect(runner.split('\n'), line).toContain(line)
    }
    expect(runner).not.toContain('%h')
    expect(runner.match(/^ReadWritePaths=/gm)).toHaveLength(1)
  })

  it("gives the heartbeat's token to a user of its own and runs nothing a job can change", () => {
    const heartbeat = unit('blackfish-runner-heartbeat.service').split('\n')
    expect(heartbeat).toContain('DynamicUser=yes')
    expect(heartbeat).toContain('LoadCredential=github-token:/etc/blackfish-runner/heartbeat-token')
    expect(heartbeat).toContain(
      'ExecStart=/opt/blackfish-runner/heartbeat.sh /var/lib/blackfish-runner'
    )
    expect(heartbeat).toContain(
      'Environment=BLACKFISH_RUNNER_JOB_PATH=/opt/blackfish-runner/tools/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
    )
    expect(heartbeat.join('\n')).not.toMatch(/^User=/m)
  })
})

describe('job-started hook of an own-user runner', () => {
  const main = {
    GITHUB_REPOSITORY: 'saltyfireball/orca',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: 'saltyfireball/orca/.github/workflows/fork-sync.yml@refs/heads/main'
  }

  const me = userInfo().username

  // Runs as this test's user, named the runner's own user unless RUNNERUSER says otherwise.
  function started(
    protectedDirs,
    adminGroups = 'no-such-group',
    extra = { BLACKFISH_RUNNER_USER: me }
  ) {
    const root = tempDir('runner-user-hook-')
    mkdirSync(join(root, 'hooks'))
    writeFileSync(join(root, 'hooks', 'job-started.sh'), readFileSync(join(here, 'job-started.sh')))
    executable(join(root, 'hooks', 'job-cleanup.sh'), 'echo cleaned')
    return spawnSync('bash', [join(root, 'hooks', 'job-started.sh')], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        ...main,
        BLACKFISH_RUNNER_PROTECTED_DIRS: protectedDirs.join(' '),
        BLACKFISH_RUNNER_ADMIN_GROUPS: adminGroups,
        ...extra
      }
    })
  }

  // BAD-2054: a runner left as the owner's service (no BLACKFISH_RUNNER_ISOLATED in its .env) ran
  // every job with no check at all.
  it('refuses a job when the runner runs as someone other than its own user, and says why', () => {
    const result = started([tempDir('runner-user-empty-')], 'no-such-group', {
      BLACKFISH_RUNNER_USER: 'no-such-runner-user'
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toContain(
      `::error::This runner runs as ${me}, not as its own user no-such-runner-user`
    )
    expect(result.stdout).toContain('set BLACKFISH_RUNNER_OWNER_RUN=1')
    expect(result.stdout).not.toContain('cleaned')
  })

  it.skipIf(me === 'blackfish-runner')(
    "refuses by default: only blackfish-runner's jobs run without the override",
    () => {
      const result = started([tempDir('runner-user-empty-')], 'no-such-group', {})
      expect(result.status).toBe(1)
      expect(result.stdout).toContain(`not as its own user blackfish-runner`)
      expect(result.stdout).not.toContain('cleaned')
    }
  )

  it('runs the job as the owner with the override, and warns in the log', () => {
    const homes = tempDir('runner-user-homes-')
    mkdirSync(join(homes, 'someone'))
    const result = started([homes], 'no-such-group', {
      BLACKFISH_RUNNER_USER: 'no-such-runner-user',
      BLACKFISH_RUNNER_OWNER_RUN: '1'
    })
    expect(result.status, result.stdout).toBe(0)
    expect(result.stdout).toContain(
      `::warning::This runner runs as ${me}, not as its own user no-such-runner-user: BLACKFISH_RUNNER_OWNER_RUN=1`
    )
    expect(result.stdout).toContain('cleaned')
  })

  it('refuses a job when it can list another home', () => {
    const homes = tempDir('runner-user-homes-')
    mkdirSync(join(homes, 'someone'))
    const result = started([join(tempDir('runner-user-empty-'), 'missing'), homes])
    expect(result.status).toBe(1)
    expect(result.stdout).toContain(`it can read ${homes}`)
    expect(result.stdout).not.toContain('cleaned')
  })

  it.skipIf(process.getuid?.() === 0)('refuses a job when its user is in an admin group', () => {
    const own = spawnSync('id', ['-gn'], { encoding: 'utf8' }).stdout.trim()
    const result = started([tempDir('runner-user-empty-')], `wheel ${own}`)
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('admin group')
    expect(result.stdout).not.toContain('cleaned')
  })

  it.skipIf(process.getuid?.() === 0)('runs the job when every other home is hidden', () => {
    const result = started([tempDir('runner-user-empty-'), '/nonexistent-home-folder'])
    expect(result.status, result.stdout).toBe(0)
    expect(result.stdout).toContain('cleaned')
  })
})

// /proc/meminfo: Linux only, like the runners.
describe.skipIf(process.platform !== 'linux')('system heartbeat', () => {
  it("gives only gh the systemd credential's token, and checks the git of the unit's job PATH", () => {
    const dir = tempDir('runner-user-heartbeat-')
    const credentials = join(dir, 'credentials')
    const jobBin = join(dir, 'job-bin')
    const ghBin = join(dir, 'gh-bin')
    for (const folder of [credentials, jobBin, ghBin]) {
      mkdirSync(folder)
    }
    writeFileSync(join(credentials, 'github-token'), 'github_pat_madeup\n')
    const gitLog = join(dir, 'git.log')
    executable(
      join(jobBin, 'git'),
      `echo "\${GH_TOKEN:-no-token}" >"${gitLog}"; echo "git version 2.50.0"`
    )
    const log = join(dir, 'gh.log')
    executable(
      join(ghBin, 'gh'),
      `echo "$GH_TOKEN $1" >>"${log}"; if [ "$1" = api ]; then echo 1; fi`
    )
    const result = spawnSync('bash', [join(here, 'heartbeat.sh'), dir], {
      encoding: 'utf8',
      env: {
        PATH: `${ghBin}:/usr/bin:/bin`,
        CREDENTIALS_DIRECTORY: credentials,
        BLACKFISH_RUNNER_JOB_PATH: jobBin,
        BLACKFISH_RUNNER_MIN_FREE_GB: '0',
        BLACKFISH_RUNNER_MIN_MEM_GB: '0',
        BLACKFISH_RUNNER_MAX_LOAD: '1000000'
      }
    })
    expect(result.status, result.stderr).toBe(0)
    expect(readFileSync(gitLog, 'utf8')).toBe('no-token\n')
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([
      'github_pat_madeup api',
      'github_pat_madeup variable'
    ])
    expect(result.stdout).not.toContain('Linux jobs go to hosted runners')
  })
})
