// Fork test (BAD-2212, FORK.md "A diff never locks the index"): finds every git diff Orca starts in
// the source and reads the arguments git would get, so a new one that can lock the index fails here.
import { execFileSync } from 'node:child_process'
import {
  globSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveGitCommand } from '../../git/command-runner/host-routing/git-command-resolution'
import { workspaceFingerprint } from '../goal-loop/goal-fingerprint'
import { gitInSource } from './git-diff-scan.test-support'

const ROOT = resolve(import.meta.dirname, '../../../..')
const SWITCH = 'diff.autoRefreshIndex=false'

// With the switch a name list would also hold files that were only touched, so the runner leaves it off.
const COMMITS = 'compares commits or the index, so it never refreshes file times'
const NAME_LISTS: Record<string, string> = {
  'src/main/fork/branch-clashes/branch-clashes-git.ts': COMMITS,
  'src/main/fork/pull-ignored-files/pull-ignored-files.ts': COMMITS,
  'src/main/fork/turn-checkpoints/turn-checkpoint-diff.ts': COMMITS,
  'src/main/fork/worker-archive/worker-archive-squash.ts': COMMITS,
  'src/main/git/source-control/mutations/staged-commit-context.ts': COMMITS,
  'src/main/git/source-control/status/status-index-past-limit.ts': COMMITS,
  'src/main/runtime/workspaces/task-folder/reviewed-member-action.ts': COMMITS,
  'src/main/source-control/original-folder-diff.ts': COMMITS,
  'src/main/text-generation/pull-request-context/pull-request-context.ts': COMMITS,
  'src/shared/git/branches/git-branch-target-proof.ts': COMMITS,
  'src/shared/git/diff/git-change-list.ts': COMMITS,
  'src/main/git/source-control/mutations/intent-to-add-discard.ts': "a person's discard follows",
  'src/shared/git/paths/git-stage-worktree-scope.ts': "a person's stage follows"
}

// Start git without the runner, for something other than a diff.
const OWN_STARTS = new Set([
  'src/cli/bot-orchestration-eval/bot-orchestration-eval-checkout.ts',
  'src/main/bots/soul-memory/bot-owner-names.ts',
  'src/main/bots/tools/bot-tools-claude-sign-in-folder.ts',
  'src/main/environment-doctor/environment-doctor-git.ts',
  'src/main/environment-doctor/environment-doctor-setup.ts',
  'src/main/fork/command-guards/command-guards-own-removal.ts',
  'src/main/ipc/wsl/wsl-move-worktree-repair-handler.ts',
  'src/main/plugins/catalog/plugin-catalog-release-entry.ts',
  'src/main/runtime/workspaces/source-control/multi-repo-status-aggregator.ts'
])

// Words on a screen, or the tools an agent may use.
const NOT_RUN = new Set([
  'src/renderer/src/components/settings/source-control/KeepLocalMainUpToDateSetting.tsx',
  'src/renderer/src/components/settings/source-control/git-search.ts',
  'src/renderer/src/components/settings/terminal/appearance/terminal-preview-content.ts',
  'src/shared/fork/reviewer-gate.ts'
])

function check(file: string, source: string): { diffs: number; problems: string[] } {
  const git = gitInSource(file, source)
  const problems: string[] = []
  for (const { line, args } of git.diffs) {
    const spawned = resolveGitCommand(
      args.map((arg) => arg ?? 'value'),
      { cwd: ROOT }
    ).args
    if (!spawned.slice(0, spawned.indexOf('diff')).includes(SWITCH) && !NAME_LISTS[file]) {
      problems.push(`${file}:${line} a diff without ${SWITCH}`)
    }
  }
  if (git.diffs.length > 0 && source.includes('useConfiguredFsmonitor')) {
    problems.push(`${file} a diff the runner may start without its read arguments`)
  }
  for (const line of git.starts) {
    if (git.diffs.length > 0 || !OWN_STARTS.has(file)) {
      problems.push(`${file}:${line} starts git without the runner`)
    }
  }
  for (const { line, text } of git.shell) {
    if (!text.includes(SWITCH) && !NOT_RUN.has(file)) {
      problems.push(`${file}:${line} a shell diff without ${SWITCH}`)
    }
  }
  return { diffs: git.diffs.length, problems }
}

describe('every git diff Orca starts', () => {
  // The whole source tree is read, about 2 s alone and more on a busy machine: hence the longer limit.
  it('leaves the index alone', () => {
    const problems: string[] = []
    const withDiffs = new Set<string>()
    for (const found of globSync('src/**/*.{ts,tsx}', { cwd: ROOT })) {
      const file = found.replaceAll('\\', '/')
      if (/\.(test|test-fixture|test-fixtures|test-support|fixture|d)\.tsx?$/.test(file)) {
        continue
      }
      const source = readFileSync(join(ROOT, file), 'utf8')
      if (!/\bdiff\b|['"`]git['"`]/.test(source)) {
        continue
      }
      const result = check(file, source)
      problems.push(...result.problems)
      if (result.diffs > 0) {
        withDiffs.add(file)
      }
    }
    expect(problems).toEqual([])
    // The scan still sees the readers the card names, and no exemption outlives its diff.
    expect([...withDiffs]).toEqual(
      expect.arrayContaining([
        'src/main/agent-hooks/first-work/first-work-branch-changes.ts',
        'src/main/fork/lost-work/lost-work-actions.ts',
        'src/main/git/source-control/status/status-line-stats.ts',
        ...Object.keys(NAME_LISTS)
      ])
    )
  }, 60_000)

  it.each([
    ['a name list', "run(['diff', '--name-only', '-z'])", 'a diff without'],
    ['one built in steps', "args.push('diff', '--raw', head)", 'a diff without'],
    ['an own start', "runProcess({ program: 'git', args: ['diff', 'HEAD'] })", 'starts git'],
    ['an own start by name', "execFile('git', ['status'])", 'starts git'],
    ['shell text', "sh('cd x && git -C y diff HEAD')", 'a shell diff without'],
    ['a shell template', 'sh(`git diff ${base}`)', 'a shell diff without'],
    [
      'the way round the read arguments',
      "run(['diff', '--stat'], { useConfiguredFsmonitor: true })",
      'without its read arguments'
    ]
  ])('fails on %s in a new file', (_name, source, problem) => {
    expect(check('src/main/new.ts', source).problems.join('\n')).toContain(problem)
  })

  it.each([
    ['a diff the runner starts', "run(['-c', 'core.quotePath=false', 'diff', '--stat', base])", 1],
    ['a list of words', "const kinds = ['edit', 'diff', 'markdown']", 0]
  ])('accepts %s', (_name, source, diffs) => {
    expect(check('src/main/new.ts', source)).toEqual({ diffs, problems: [] })
  })
})

describe.skipIf(process.platform === 'win32')("a goal loop's look at the workspace", () => {
  let dir = ''
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  it('never writes the index, and still sees an edit', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-goal-fingerprint-'))
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' })
    writeFileSync(join(dir, 'a.txt'), 'one\n')
    git('init', '-q')
    git('add', '.')
    git('-c', 'user.name=T', '-c', 'user.email=t@example.test', 'commit', '-qm', 'base')
    const touched = new Date(Date.UTC(2026, 0, 1))
    utimesSync(join(dir, 'a.txt'), touched, touched)
    const index = () => {
      const { ino, mtimeNs } = statSync(join(dir, '.git', 'index'), { bigint: true })
      return `${ino} ${mtimeNs}`
    }
    const before = index()
    const clean = await workspaceFingerprint(dir)
    expect(index()).toBe(before)
    writeFileSync(join(dir, 'a.txt'), 'two\n')
    expect(await workspaceFingerprint(dir)).not.toBe(clean)
    expect(index()).toBe(before)
  })
})
