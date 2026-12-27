// BAD-1720, BAD-1759: a project whose repository names a post-checkout hook and a smudge filter
// (both written after the base commit, as an agent in the main checkout could), and the real runtime
// over a store that knows only that project. `ran()` lists the programs that ran, in order.
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

export function programsProject(
  roots: string[],
  trusted: boolean,
  storeExtras: Record<string, unknown> = {}
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-programs-off-')))
  roots.push(root)
  const repoPath = join(root, 'repo')
  git(root, 'init', '-q', '-b', 'main', 'repo')
  git(repoPath, 'config', 'user.name', 'Sample Person')
  git(repoPath, 'config', 'user.email', 'sample@example.invalid')
  writeFileSync(join(repoPath, '.gitattributes'), '*.dat filter=sample\n')
  writeFileSync(join(repoPath, 'a.dat'), 'stored\n')
  git(repoPath, 'add', '-A')
  git(repoPath, 'commit', '-qm', 'base')
  const marker = join(root, 'marker')
  git(
    repoPath,
    'config',
    'filter.sample.smudge',
    `sh -c 'echo smudge >> "${marker}"; sed s/stored/SMUDGED/'`
  )
  const hook = join(repoPath, '.git', 'hooks', 'post-checkout')
  writeFileSync(hook, `#!/bin/sh\necho hook >> "${marker}"\n`)
  chmodSync(hook, 0o755)
  const repo = {
    id: 'repo-sample',
    path: repoPath,
    displayName: 'Sample',
    badgeColor: '',
    addedAt: 0,
    kind: 'git'
  }
  const settings = { workspaceDir: join(root, 'ws'), nestWorkspaces: false, branchPrefix: 'none' }
  const ui = trusted ? { trustedOrcaHooks: { [repo.id]: { all: true } } } : {}
  const known: Record<string, unknown> = {
    getSettings: () => settings,
    getRepos: () => [repo],
    getRepo: (id: string) => (id === repo.id ? repo : undefined),
    getUI: () => ui,
    getWorktreeMeta: () => undefined,
    getAllWorktreeMeta: () => ({}),
    getAllWorktreeLineage: () => ({}),
    setWorktreeMeta: (_id: string, meta: object) => ({ ...meta }),
    ...storeExtras
  }
  // The create reads more of the store than these tests care about: lists are empty, the rest unset.
  const store = new Proxy(known, {
    get: (target, key) =>
      typeof key === 'string' && key in target
        ? target[key]
        : /^get\w+s$/u.test(String(key))
          ? () => []
          : () => undefined
  })
  const runtime = new OrcaRuntimeService(store as never)
  const ran = (): string[] =>
    existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n') : []
  const content = (worktreePath: string): string =>
    readFileSync(join(worktreePath, 'a.dat'), 'utf8')
  return { root, repo, runtime, ran, content, marker }
}

export type ProgramsProject = ReturnType<typeof programsProject>
