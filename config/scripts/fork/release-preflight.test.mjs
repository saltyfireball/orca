// BAD-1981: the release preflight runs fork-sync's own sync steps, and fork-sync's release run is
// gated on its status.
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import YAML from 'yaml'
import {
  SERVER_CHECKS,
  SYNC_FIRST_STEP,
  SYNC_LAST_STEP,
  asRunnerAccount,
  builderFileProblems,
  builderRepoPaths,
  homeRelative,
  inEmptyHome,
  literalEnv,
  parseArgs,
  phoneChecks,
  preflightWorkers,
  runShell,
  runnerEnv,
  suppliedEnv,
  syncCheckSteps,
  withWorkers
} from './release-preflight.mjs'
import {
  emptyHomeEnv,
  makeEmptyHome,
  presentToolDirs,
  readOnlyHomeCommand,
  requireReadOnlyHome
} from './preflight-home.mjs'
import { writeRunnerShims } from './runner-path.mjs'

const ROOT = join(import.meta.dirname, '..', '..', '..')
const read = (file) => YAML.parse(readFileSync(join(ROOT, file), 'utf8'))
const workflow = read('.github/workflows/fork-sync.yml')
const readAction = (uses) => read(join(uses, 'action.yml'))

/** Only Linux 6.2 or later can; the preflight refuses to run its test steps elsewhere on Linux. */
function canMakeHomeReadOnly() {
  try {
    requireReadOnlyHome(readOnlyHomeCommand(tmpdir(), []))
    return process.platform === 'linux'
  } catch {
    return false
  }
}

describe('release preflight', () => {
  it('runs the sync job from its install to its main build, local actions opened', () => {
    const steps = syncCheckSteps(workflow, readAction, '/work/sync', suppliedEnv(8))
    const names = steps.map((step) => step.name)
    expect(names[0]).toBe(SYNC_FIRST_STEP)
    expect(names.at(-1)).toBe(SYNC_LAST_STEP)
    expect(names).toEqual(
      expect.arrayContaining([
        'Typecheck',
        'Fork tests',
        'Blackfish Cloud tests',
        'Mobile typecheck',
        'Mobile fork tests',
        'Install mobile dependencies: Install mobile dependencies'
      ])
    )
    // Each step is the workflow's own text, in its own folder.
    const forkTests = workflow.jobs.sync.steps.find((step) => step.name === 'Fork tests')
    expect(steps.find((step) => step.name === 'Fork tests').run).toBe(forkTests.run)
    // The runner's worker count is an expression; the preflight gives its own.
    if (forkTests.env?.FORK_TEST_WORKERS) {
      expect(steps.find((step) => step.name === 'Fork tests').env.FORK_TEST_WORKERS).toBe('8')
    }
    expect(steps.find((step) => step.name === 'Mobile typecheck').cwd).toBe('/work/sync/mobile')
    expect(steps.find((step) => step.name === SYNC_LAST_STEP).env).toEqual({
      ORCA_ELECTRON_VITE_TARGET: 'main'
    })
  })

  it('fails by name on a sync step it cannot run the same way', () => {
    const withStep = (step) => ({
      jobs: {
        sync: {
          steps: [
            { name: SYNC_FIRST_STEP, run: 'pnpm install' },
            step,
            { name: SYNC_LAST_STEP, run: 'x' }
          ]
        }
      }
    })
    expect(() =>
      syncCheckSteps(withStep({ name: 'Lint', run: 'echo ${{ inputs.x }}' }), readAction)
    ).toThrow(/"Lint" uses a workflow expression/)
    expect(() =>
      syncCheckSteps(
        withStep({ name: 'Env', run: 'x', env: { A: '${{ runner.os }}' } }),
        readAction
      )
    ).toThrow(/"Env" sets A from a workflow expression/)
    expect(
      syncCheckSteps(
        withStep({ name: 'Env', run: 'x', env: { FORK_TEST_WORKERS: '${{ runner.x }}' } }),
        readAction,
        '.',
        suppliedEnv(3)
      )[1].env
    ).toEqual({ FORK_TEST_WORKERS: '3' })
    expect(() =>
      syncCheckSteps(withStep({ name: 'Cache', uses: 'actions/cache@v4' }), readAction)
    ).toThrow(/"Cache" uses actions\/cache@v4/)
    expect(() =>
      syncCheckSteps(withStep({ name: 'Win', run: 'x', shell: 'pwsh' }), readAction)
    ).toThrow(/runs in pwsh/)
    expect(() => syncCheckSteps({ jobs: { sync: { steps: [] } } }, readAction)).toThrow(
      /no longer runs/
    )
  })

  it('keeps the release checks its server lane runs pointed at scripts that exist', () => {
    for (const check of SERVER_CHECKS) {
      for (const script of check.run.match(/config\/scripts\/[\w/.-]+\.(?:mjs|cjs)/g) ?? []) {
        expect(() => readFileSync(join(ROOT, script)), script).not.toThrow()
      }
    }
    // build-mac and build-windows run the same module check after their bundles.
    expect(SERVER_CHECKS.map((check) => check.run).join('\n')).toContain(
      'node config/scripts/fork/verify-built-modules-load.mjs\n'
    )
  })

  it('keeps the phone lane pointed at scripts that exist (BAD-1996)', () => {
    const checks = phoneChecks('/work/testflight')
    for (const check of checks) {
      for (const script of check.run.match(/config\/scripts\/[\w/.-]+\.(?:mjs|cjs)/g) ?? []) {
        expect(() => readFileSync(join(ROOT, script)), script).not.toThrow()
      }
    }
    expect(checks.map((check) => check.run.split(' ').slice(0, 4).join(' '))).toEqual(
      expect.arrayContaining([
        'node config/scripts/fork/phone-checks.mjs engine',
        'node config/scripts/fork/phone-checks.mjs desktop',
        'node config/scripts/fork/phone-checks.mjs testflight --work'
      ])
    )
  })

  it('names the builder config files and flags a missing or untracked one', () => {
    const paths = builderRepoPaths({
      mac: { icon: 'resources/fork/brand/build/icon.icns' },
      win: {
        icon: 'resources/fork/brand/build/icon.ico',
        extraResources: [{ from: 'resources/**' }]
      },
      files: ['out/**', 'resources/skills/']
    })
    expect(paths).toEqual([
      'resources/fork/brand/build/icon.icns',
      'resources/fork/brand/build/icon.ico',
      'resources/skills'
    ])
    expect(
      builderFileProblems(paths, {
        exists: (path) => path !== 'resources/skills',
        tracked: (path) => !path.endsWith('.ico')
      })
    ).toEqual([
      'resources/fork/brand/build/icon.ico: not tracked by git (an ignore rule?), so no runner has it',
      'resources/skills: missing'
    ])
  })

  // BAD-2132: a test that let tmux pick the shell passed here and failed each release on that runner.
  it.skipIf(process.platform === 'win32')(
    "runs a sync step with the Linux runner account's shell and umask",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'preflight-account-'))
      const fd = openSync(join(dir, 'log'), 'w')
      try {
        const real = join(dir, 'real-tmux')
        writeFileSync(real, '#!/bin/sh\necho "tmux: $(printenv SHELL)"\n', { mode: 0o755 })
        const shims = writeRunnerShims(join(dir, 'shims'), { tools: [], tmux: real })
        const path = `${shims}:${process.env.PATH}`
        const env = runnerEnv({ home: dir, user: 'u', path, gitConfig: '' })
        const run = 'echo "account: [$(printenv SHELL || true)] $(umask)"; tmux; SHELL=/bin/sh tmux'
        const step = { name: 'account', run, cwd: dir, env: {} }
        expect(await runShell(asRunnerAccount(step), env, fd)).toBe(0)
      } finally {
        closeSync(fd)
      }
      const log = readFileSync(join(dir, 'log'), 'utf8')
      rmSync(dir, { recursive: true, force: true })
      expect(log).toContain('account: [] 0077\ntmux: /usr/sbin/nologin\ntmux: /bin/sh\n')
      const setup = (file) =>
        readFileSync(join(ROOT, 'config/scripts/fork/linux-runner', file), 'utf8')
      expect(setup('setup-runner-user.sh')).toContain('--shell /usr/sbin/nologin "$user"')
      expect(setup('system/blackfish-runner@.service')).toContain('\nUMask=0077\n')
    }
  )

  it('gives each step a runner env, not the session one', () => {
    const env = runnerEnv({ home: '/h', user: 'u', path: '/s:/usr/bin', gitConfig: '/h/empty' })
    expect(env).toMatchObject({
      CI: 'true',
      TZ: 'UTC',
      PATH: '/s:/usr/bin',
      GIT_CONFIG_GLOBAL: '/h/empty'
    })
    expect(Object.keys(env)).not.toContain('SSH_AUTH_SOCK')
    expect(literalEnv({ A: 'on', B: '${{ secrets.B }}' }, { C: 4096 })).toEqual({
      A: 'on',
      C: '4096'
    })
    expect(homeRelative('/home/u/.local/state/x.log', '/home/u')).toBe('~/.local/state/x.log')
    expect(homeRelative('/tmp/x.log', '/home/u')).toBe('/tmp/x.log')
  })

  // BAD-2347: a file already up to date in the real home hid a test that writes it.
  it("marks the phone lane's test steps for an empty home", () => {
    expect(phoneChecks('/w').flatMap((check) => (check.emptyHome ? [check.run] : []))).toEqual([
      'node config/scripts/fork/phone-checks.mjs engine',
      "node config/scripts/fork/phone-checks.mjs testflight --work '/w'"
    ])
  })

  it('names the tools and caches of the real home one by one', () => {
    const exists = (dir) => !dir.endsWith('.rustup')
    const toolDirs = presentToolDirs('/h', { env: { CARGO_HOME: '/opt/cargo' }, exists })
    expect(toolDirs).toMatchObject({ npm_config_cache: '/h/.npm', CARGO_HOME: '/opt/cargo' })
    expect(toolDirs).not.toHaveProperty('RUSTUP_HOME')
    const step = { name: 'x', run: 'x', env: { HOME: '/h', A: '1' } }
    const home = { env: emptyHomeEnv('/empty', toolDirs), command: ['wrap'] }
    expect(inEmptyHome(step, home)).toMatchObject({
      command: ['wrap'],
      env: { ...toolDirs, A: '1', HOME: '/empty', XDG_CONFIG_HOME: '/empty/.config' }
    })
  })

  it.skipIf(!canMakeHomeReadOnly())(
    'fails a step that writes to the real home, and lets it write its own home and state',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'preflight-home-test-'))
      const real = join(dir, 'real')
      const state = join(real, 'state')
      mkdirSync(state, { recursive: true })
      const emptyHome = makeEmptyHome(dir)
      const fd = openSync(join(dir, 'log'), 'w')
      const command = readOnlyHomeCommand(real, [state])
      const base = { PATH: process.env.PATH, HOME: real }
      const run = (text) =>
        runShell(
          inEmptyHome(
            { name: 'home', run: text, cwd: dir, env: {} },
            { env: emptyHomeEnv(emptyHome, {}), command }
          ),
          base,
          fd
        )
      try {
        expect(await run(`touch "$HOME/a" "$XDG_CONFIG_HOME/b" '${state}/c'`)).toBe(0)
        expect(await run(`echo x > '${real}/d'`)).not.toBe(0)
        expect(readdirSync(real)).toEqual(['state'])
        expect(readdirSync(emptyHome).sort()).toEqual(['.config', 'a'])
      } finally {
        closeSync(fd)
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )

  it('refuses to run the test steps where the real home cannot be made read-only', () => {
    expect(() => requireReadOnlyHome(['no-such-program', '--'])).toThrow(/need Landlock/)
  })

  it('changes only the vitest worker count of a step', () => {
    expect(preflightWorkers({}, 32)).toBe(8)
    expect(preflightWorkers({}, 4)).toBe(2)
    expect(preflightWorkers({ BLACKFISH_PREFLIGHT_MAX_WORKERS: '12' }, 4)).toBe(12)
    expect(preflightWorkers({ BLACKFISH_PREFLIGHT_MAX_WORKERS: 'x' }, 16)).toBe(4)
    expect(withWorkers('filters=$(x)\npnpm test $filters --maxWorkers=2', 8)).toBe(
      'filters=$(x)\npnpm test $filters --maxWorkers=8'
    )
  })

  it('parses its arguments', () => {
    expect(parseArgs(['run', 'linux', '--sha', 'abc', '--report'], { HOME: '/h' })).toMatchObject({
      sha: 'abc',
      report: true,
      stateDir: '/h/.local/state/blackfish-preflight'
    })
    expect(() => parseArgs(['run', 'windows', '--sha', 'abc'])).toThrow(/Usage/)
    expect(() => parseArgs(['run', 'linux'])).toThrow(/--sha/)
    expect(parseArgs(['builder-files'])).toEqual({ command: 'builder-files' })
  })
})

describe('fork-sync release gate', () => {
  const jobs = workflow.jobs

  it('checks blackfish/preflight first, on every release run', () => {
    expect(jobs.preflight.if).toBe("github.repository != 'stablyai/orca' && inputs.release")
    // BAD-2019: no repository variable turns the gate off; only the logged skip_preflight input.
    expect(jobs.preflight.if).not.toContain('vars.')
    expect(workflow.on.workflow_dispatch.inputs.skip_preflight).toMatchObject({
      default: false,
      type: 'boolean'
    })
    expect(jobs.preflight.permissions).toEqual({ contents: 'read', statuses: 'read' })
    const gate = jobs.preflight.steps.at(-1).run
    expect(gate).toContain('set -- gate --sha "$SHA"')
    expect(gate).toContain('node config/scripts/fork/preflight-status.mjs "$@"')
    // BAD-2005: the gate names the account whose status counts.
    expect(gate).toContain('--login "$LOGIN"')
    expect(gate).toContain('if [ "$SKIP" = true ]; then\n  set -- "$@" --skip-by "$ACTOR"')
    expect(jobs.preflight.steps.at(-1).env).toMatchObject({
      SKIP: '${{ inputs.skip_preflight }}',
      ACTOR: '${{ github.triggering_actor }}'
    })
    // BAD-2055: no fallback to the owner; the gate refuses an unset variable.
    expect(jobs.preflight.steps.at(-1).env.LOGIN).toBe('${{ vars.BLACKFISH_PREFLIGHT_LOGIN }}')
  })

  it('holds the sync job, and so every build, behind it', () => {
    expect(jobs.sync.needs).toEqual(['runner', 'preflight'])
    expect(jobs.sync.if).toContain(
      "needs.preflight.result == 'success' || needs.preflight.result == 'skipped'"
    )
    const pinned = jobs.sync.steps.find(
      (step) => step.name === 'Build only the commit the preflight passed'
    )
    expect(pinned.if).toBe("needs.preflight.result == 'success'")
    // A stopped run publishes no sync status.
    expect(jobs.status.if).toContain("needs.preflight.result != 'failure'")
  })
})
