// BAD-2018: the blackfish-release Mac runners move to a hidden user of their own, so a release job
// cannot read the owner's home, keys, gh login or login keychain. The setup never stops a runner
// before it is idle, never writes the owner's home into a runner's environment or daemon, and never
// puts its user in a group that reads homes; the job-started hook refuses a job when the runner can
// still see another home, and the self-signed build (which needs sudo) never picks the runner.
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const here = import.meta.dirname
const script = join(here, 'setup-runner-user.sh')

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

function registration(home, folder, name, url = 'https://github.com/saltyfireball/orca') {
  mkdirSync(join(home, folder), { recursive: true })
  // The runner writes .runner with a byte order mark.
  writeFileSync(
    join(home, folder, '.runner'),
    `\uFEFF{\n  "agentName": "${name}",\n  "gitHubUrl": "${url}",\n  "workFolder": "_work"\n}`
  )
}

// An owner home with release runners 1 and 2 (in folders not named after them), a runner of another
// repository, and a dscl that knows only the owner.
function machine() {
  const dir = tempDir('mac-runner-setup-')
  const home = join(dir, 'Users', 'someone')
  registration(home, 'actions-runner-a', 'blackfish-release-mac-1')
  registration(home, 'actions-runner-b', 'blackfish-release-mac-2')
  registration(home, 'actions-runner-c', 'other-mac-1', 'https://github.com/someone/other')
  writeFileSync(
    join(home, 'actions-runner-a', '.env'),
    `JAVA_HOME=/opt/java/Home\nHOME=${home}/actions-runner-a/_home\n`
  )
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  executable(
    join(bin, 'dscl'),
    'case "$3" in /Users/someone) [ "$4" = UniqueID ] && echo "UniqueID: 501"; exit 0 ;; esac\n' +
      '[ "$2" = -list ] && { echo "a 401"; echo "b 402"; exit 0; }\nexit 56'
  )
  executable(join(bin, 'launchctl'), 'exit 113')
  const env = {
    PATH: `${bin}:/usr/bin:/bin`,
    BLACKFISH_SETUP_OWNER_HOME: home,
    BLACKFISH_SETUP_BASE: join(dir, 'var', 'blackfish-runner'),
    BLACKFISH_SETUP_DAEMON_DIR: join(dir, 'LaunchDaemons'),
    BLACKFISH_SETUP_LOG_DIR: join(dir, 'Logs')
  }
  return { home, env }
}

function setup(args, env) {
  return spawnSync('/bin/bash', [script, ...args], { encoding: 'utf8', env })
}

describe.skipIf(process.platform !== 'darwin')('mac setup-runner-user.sh', () => {
  it.skipIf(process.getuid?.() === 0)('refuses to change anything when not run as root', () => {
    const { env } = machine()
    const result = setup(['--owner', 'someone'], env)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('run it as root')
    expect(result.stdout).toBe('')
  })

  it('makes a hidden user no group reads homes with, and moves each runner only once it is idle', () => {
    const { home, env } = machine()
    const result = setup(['--dry-run', '--owner', 'someone'], env)
    expect(result.status, result.stderr).toBe(0)
    const lines = result.stdout.split('\n')
    for (const line of [
      '+ dscl . -create /Users/_blackfishrunner UniqueID 403',
      '+ dscl . -create /Users/_blackfishrunner PrimaryGroupID 403',
      '+ dscl . -create /Users/_blackfishrunner Password *',
      '+ dscl . -create /Users/_blackfishrunner UserShell /usr/bin/false',
      '+ dscl . -create /Users/_blackfishrunner IsHidden 1'
    ]) {
      expect(lines, line).toContain(line)
    }
    expect(result.stdout).not.toMatch(/dseditgroup|GroupMembership|PrimaryGroupID 20\b/)
    // The isolation check comes before any runner is touched.
    const check = lines.indexOf(`+ check that _blackfishrunner cannot list ${home}`)
    expect(check).toBeGreaterThan(0)
    expect(check).toBeLessThan(lines.findIndex((line) => line.startsWith('+ rsync')))

    for (const n of [1, 2]) {
      const agent = `gui/501/actions.runner.saltyfireball-orca.blackfish-release-mac-${n}`
      const idle = lines.indexOf(`+ wait until blackfish-release-mac-${n} has no job (up to 3600s)`)
      expect(idle).toBeGreaterThan(lines.findIndex((line) => line.includes('LaunchDaemons')))
      expect(lines.slice(idle + 1, idle + 5)).toEqual([
        `+ launchctl bootout ${agent}`,
        `+ launchctl disable ${agent}`,
        `+ launchctl enable system/blackfish-runner.release-mac-${n}`,
        `+ launchctl bootstrap system ${env.BLACKFISH_SETUP_DAEMON_DIR}/blackfish-runner.release-mac-${n}.plist`
      ])
    }
    // Only this repository's release runners, copied without the job's work, home, temp or logs.
    expect(result.stdout).toMatch(
      /\+ rsync -a --exclude=\/_work --exclude=\/_home --exclude=\/_tmp --exclude=\/_diag .*actions-runner-a\//
    )
    expect(result.stdout).not.toContain('actions-runner-c')
    // Nothing of the owner's home reaches a runner's environment or its daemon.
    const envFile = result.stdout.split('runner-1/.env (0600)\n')[1].split('\n+ ')[0]
    expect(envFile).toContain('BLACKFISH_RUNNER_ISOLATED=1')
    expect(envFile).toContain('JAVA_HOME=/opt/java/Home')
    const daemon = result.stdout.split('release-mac-1.plist (root 0644)\n')[1].split('\n+ ')[0]
    expect(daemon).toMatch(/<key>UserName<\/key>\s*<string>_blackfishrunner<\/string>/)
    expect(daemon).toMatch(/<key>Umask<\/key>\s*<integer>18<\/integer>/)
    for (const text of [envFile, daemon]) {
      expect(text).not.toContain(home)
    }
  })

  it("rolls back by booting out the daemons and starting the owner's agents again", () => {
    const { env } = machine()
    const result = setup(['--dry-run', '--owner', 'someone', '--rollback'], env)
    expect(result.status, result.stderr).toBe(0)
    const agent = 'gui/501/actions.runner.saltyfireball-orca.blackfish-release-mac-1'
    expect(result.stdout).toContain(
      [
        '+ launchctl bootout system/blackfish-runner.release-mac-1',
        '+ launchctl disable system/blackfish-runner.release-mac-1'
      ].join('\n')
    )
    expect(result.stdout).toContain(
      [
        `+ launchctl enable ${agent}`,
        `+ launchctl bootstrap gui/501 ${env.BLACKFISH_SETUP_OWNER_HOME}/Library/LaunchAgents/actions.runner.saltyfireball-orca.blackfish-release-mac-1.plist`
      ].join('\n')
    )
    // BAD-2054: the owner's runner gets the hooks and the visible override before it starts.
    const lines = result.stdout.split('\n')
    const folder = `${env.BLACKFISH_SETUP_OWNER_HOME}/actions-runner-a`
    const stop = lines.indexOf('+ launchctl disable system/blackfish-runner.release-mac-1')
    const hook = lines.indexOf(`+ as someone: write ${folder}/hooks/job-started.sh (0700)`)
    const envAt = lines.indexOf(`+ as someone: write ${folder}/.env (0600)`)
    const start = lines.indexOf(`+ launchctl enable ${agent}`)
    expect(hook).toBeGreaterThan(stop)
    expect(envAt).toBeGreaterThan(hook)
    expect(start).toBeGreaterThan(envAt)
    expect(lines.slice(envAt + 1, start)).toEqual([
      '    JAVA_HOME=/opt/java/Home',
      `    HOME=${folder}/_home`,
      `    ACTIONS_RUNNER_HOOK_JOB_STARTED=${folder}/hooks/job-started.sh`,
      `    ACTIONS_RUNNER_HOOK_JOB_COMPLETED=${folder}/hooks/job-cleanup.sh`,
      '    BLACKFISH_RUNNER_OWNER_RUN=1'
    ])
    expect(result.stdout).toContain('BLACKFISH_RUNNER_OWNER_RUN=1 in each runner')
    expect(result.stdout).not.toContain('rsync')
    expect(result.stdout).not.toContain('dscl')
  })

  it('refuses an owner of root', () => {
    const { env } = machine()
    const result = setup(['--dry-run', '--owner', 'root'], env)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('no owner')
  })
})

describe('job-started hook of a Mac release runner', () => {
  const dispatch = {
    GITHUB_REPOSITORY: 'saltyfireball/orca',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: 'saltyfireball/orca/.github/workflows/fork-sync.yml@refs/heads/main'
  }

  const me = userInfo().username

  // Runs as this test's user, named the runner's own user unless `user` says otherwise.
  function started(
    protectedDirs,
    {
      adminGroups = 'no-such-group',
      event = dispatch,
      umask = '022',
      user = { BLACKFISH_RUNNER_USER: me }
    } = {}
  ) {
    const root = tempDir('mac-runner-hook-')
    mkdirSync(join(root, 'hooks'))
    writeFileSync(join(root, 'hooks', 'job-started.sh'), readFileSync(join(here, 'job-started.sh')))
    executable(join(root, 'hooks', 'job-cleanup.sh'), 'echo cleaned')
    const hook = join(root, 'hooks', 'job-started.sh')
    return spawnSync('bash', ['-c', `umask ${umask} && exec bash "$0"`, hook], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        ...event,
        BLACKFISH_RUNNER_PROTECTED_DIRS: protectedDirs.join(' '),
        BLACKFISH_RUNNER_ADMIN_GROUPS: adminGroups,
        ...user
      }
    })
  }

  it('refuses a job that is not the release workflow dispatched from main', () => {
    const result = started([tempDir('mac-runner-empty-')], {
      event: { ...dispatch, GITHUB_EVENT_NAME: 'push' }
    })
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('cleaned')
  })

  // BAD-2054: a runner left as the owner's LaunchAgent (no BLACKFISH_RUNNER_ISOLATED in its .env)
  // ran every job with no check at all.
  it('refuses a job when the runner runs as someone other than its own user, and says why', () => {
    const result = started([tempDir('mac-runner-empty-')], {
      user: { BLACKFISH_RUNNER_USER: 'no-such-runner-user' }
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toContain(
      `::error::This runner runs as ${me}, not as its own user no-such-runner-user`
    )
    expect(result.stdout).toContain('set BLACKFISH_RUNNER_OWNER_RUN=1')
    expect(result.stdout).not.toContain('cleaned')
  })

  it.skipIf(me === '_blackfishrunner')(
    "refuses by default: only _blackfishrunner's jobs run without the override",
    () => {
      const result = started([tempDir('mac-runner-empty-')], { user: {} })
      expect(result.status).toBe(1)
      expect(result.stdout).toContain('not as its own user _blackfishrunner')
      expect(result.stdout).not.toContain('cleaned')
    }
  )

  it('runs the job as the owner with the override, and warns in the log', () => {
    const home = tempDir('mac-runner-home-')
    writeFileSync(join(home, '.zshrc'), '')
    const result = started([home], {
      user: { BLACKFISH_RUNNER_USER: 'no-such-runner-user', BLACKFISH_RUNNER_OWNER_RUN: '1' }
    })
    expect(result.status, result.stdout).toBe(0)
    expect(result.stdout).toContain(
      `::warning::This runner runs as ${me}, not as its own user no-such-runner-user: BLACKFISH_RUNNER_OWNER_RUN=1`
    )
    expect(result.stdout).toContain('cleaned')
  })

  it('refuses a job when it can list another home', () => {
    const home = tempDir('mac-runner-home-')
    writeFileSync(join(home, '.zshrc'), '')
    const result = started([join(tempDir('mac-runner-empty-'), 'missing'), home])
    expect(result.status).toBe(1)
    expect(result.stdout).toContain(`it can read ${home}`)
    expect(result.stdout).not.toContain('cleaned')
  })

  it.skipIf(process.getuid?.() === 0)('refuses a job when its user is in an admin group', () => {
    const own = spawnSync('id', ['-gn'], { encoding: 'utf8' }).stdout.trim()
    const result = started([tempDir('mac-runner-empty-')], { adminGroups: `wheel ${own}` })
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('admin group')
    expect(result.stdout).not.toContain('cleaned')
  })

  it.skipIf(process.getuid?.() === 0)('refuses a job whose umask hides files from others', () => {
    const result = started([tempDir('mac-runner-empty-')], { umask: '077' })
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('umask 0077')
    expect(result.stdout).not.toContain('cleaned')
  })

  it.skipIf(process.getuid?.() === 0)('runs the job when every other home is hidden', () => {
    const result = started([tempDir('mac-runner-empty-'), '/nonexistent-home-folder'])
    expect(result.status, result.stdout).toBe(0)
    expect(result.stdout).toContain('cleaned')
  })
})

describe('fork-sync Mac runner pick', () => {
  const workflow = readFileSync(
    resolve(here, '../../../../.github/workflows/fork-sync.yml'),
    'utf8'
  )

  it('sends build-mac to the release runner only with the Developer ID identity', () => {
    const pick = workflow.slice(workflow.indexOf('- name: Pick the Mac runner'))
    const step = pick.slice(0, pick.indexOf('\n\n'))
    expect(step).toContain("DEVELOPER_ID: ${{ secrets.FORK_MAC_DEVID_P12_B64 != '' }}")
    expect(step).toContain('if [ "$DISPATCHED" = true ] && [ "$DEVELOPER_ID" = true ]; then')
    const buildMac = workflow.slice(workflow.indexOf('\n  build-mac:\n'))
    const runsOn = buildMac.match(/^ {4}runs-on: (.*)$/m)[1]
    expect(runsOn).toBe(`\${{ fromJSON(needs.runner.outputs.mac || '"macos-15"') }}`)
    expect(workflow.match(/"blackfish-release"\]/g)).toHaveLength(1)
  })
})
