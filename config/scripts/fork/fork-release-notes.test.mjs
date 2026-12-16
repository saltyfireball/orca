// BAD-1851: fork release notes over a throwaway git history.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  forkMdLine,
  generateReleaseNotes,
  parseForkTag,
  previousForkRelease,
  upstreamTagOf
} from './fork-release-notes.mjs'

const SCRIPT = resolve(import.meta.dirname, 'fork-release-notes.mjs')
const REPO = 'example/fork'

const IDENTITY = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com'
}

let root

function git(cwd, ...args) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...IDENTITY }
  })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  }
  return result.stdout.trim()
}

function commit(cwd, file, message) {
  writeFileSync(join(cwd, file), `${message}\n`)
  git(cwd, 'add', file)
  git(cwd, 'commit', '-q', '-m', message)
  return git(cwd, 'rev-parse', 'HEAD')
}

const FORK_MD = [
  '# Fork',
  '',
  '- **Approvals for widgets (BAD-20).** Text.',
  '- **Colour picker (BAD-21).** Text.',
  '',
  '## Merge notes: upstream v1.2.4 (BAD-30)',
  '',
  '## Patch list',
  '',
  '1. `BAD-2 Something`',
  '2. `BAD-22 The crash on open is fixed`',
  ''
].join('\n')

/**
 * upstream: u1 (v1.2.3) - u2 (v1.2.4, after the fork branched). fork main: u1 + FORK.md + BAD-2
 * (tag v1.2.3001) + BAD-20 twice + an unkeyed commit + a side-branch merge + Merge upstream v1.2.4
 * + BAD-30 + BAD-21 + BAD-22 + BAD-23 (tag v1.2.4001). v1.2.3002 is a release cut later from the
 * BAD-2 commit's child on a line never merged, so it is not an ancestor of v1.2.4001.
 */
function setUp() {
  const repo = join(root, 'repo')
  git(root, 'init', '-q', '-b', 'main', repo)
  commit(repo, 'up.txt', 'u1')
  git(repo, 'tag', 'v1.2.3')
  git(repo, 'switch', '-q', '-c', 'upstream')
  commit(repo, 'up2.txt', 'u2 upstream-only work')
  git(repo, 'tag', 'v1.2.4')
  git(repo, 'switch', '-q', 'main')
  writeFileSync(join(repo, 'FORK.md'), FORK_MD)
  git(repo, 'add', 'FORK.md')
  commit(repo, 'a.txt', 'BAD-2 Something')
  git(repo, 'tag', 'v1.2.3001')
  git(repo, 'switch', '-q', '-c', 'hotfix')
  commit(repo, 'x.txt', 'Hotfix released from a side line')
  git(repo, 'tag', 'v1.2.3002')
  git(repo, 'switch', '-q', 'main')
  git(repo, 'switch', '-q', '-c', 'side')
  commit(repo, 's.txt', 'Side branch work')
  git(repo, 'switch', '-q', 'main')
  commit(repo, 'b.txt', 'BAD-20 Widgets wait for a person before they change')
  commit(repo, 'c.txt', 'BAD-20 Widget test')
  commit(repo, 'd.txt', 'Tidy the readme')
  git(repo, 'merge', '-q', '--no-ff', '-m', 'Merge branch side', 'side')
  git(repo, 'merge', '-q', '--no-ff', '-m', 'Merge upstream v1.2.4 into main', 'v1.2.4')
  commit(repo, 'e.txt', 'BAD-30 Fork tests follow upstream v1.2.4')
  commit(repo, 'f.txt', 'BAD-21 Adds a colour picker')
  commit(repo, 'g.txt', 'BAD-22 The crash on open is fixed')
  commit(repo, 'h.txt', 'BAD-23: Rename a module')
  git(repo, 'tag', 'v1.2.4001')
  return repo
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fork-release-notes-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('fork release tags', () => {
  it('reads fork tags and their upstream base, and leaves upstream and other tags out', () => {
    expect(parseForkTag('v1.4.310001')).toEqual({ major: 1, minor: 4, base: 310, n: 1 })
    expect(upstreamTagOf('v1.4.310012')).toBe('v1.4.310')
    for (const tag of ['v1.4.310', 'v1.4.310000', 'v1.4.310001-rc.1', 'dev-abc', '1.4.310001']) {
      expect(parseForkTag(tag)).toBeNull()
    }
  })

  it('takes the highest fork release that is an ancestor', () => {
    const ancestors = new Set(['v1.2.3001', 'v1.2.3'])
    const isAncestor = (name) => ancestors.has(name)
    expect(
      previousForkRelease(
        'v1.2.4001',
        'sha',
        ['v1.2.3001', 'v1.2.3002', 'v1.2.3', 'v1.2.4001'],
        isAncestor
      )
    ).toBe('v1.2.3001')
    expect(previousForkRelease('v1.2.4001', 'sha', ['v1.2.3'], isAncestor)).toBeNull()
  })

  it('links a heading first, then a feature bullet, and the patch list only as a last resort', () => {
    expect(forkMdLine(FORK_MD, 'BAD-30')).toBe(6)
    expect(forkMdLine(FORK_MD, 'BAD-20')).toBe(3)
    expect(forkMdLine(FORK_MD, 'BAD-22')).toBe(11)
    expect(forkMdLine(FORK_MD, 'BAD-23')).toBeNull()
    expect(forkMdLine('BAD-200 only', 'BAD-20')).toBeNull()
  })
})

describe('generateReleaseNotes', () => {
  it('lists each card once, grouped, with unkeyed commits apart and no upstream commits', () => {
    const repo = setUp()
    const sha = git(repo, 'rev-parse', 'v1.2.4001')
    const tags = git(repo, 'tag', '-l', 'v*').split('\n')
    const { previous, notes } = generateReleaseNotes({
      cwd: repo,
      tag: 'v1.2.4001',
      sha,
      repo: REPO,
      releases: tags
    })
    expect(previous).toBe('v1.2.3001')
    const blob = `https://github.com/${REPO}/blob/v1.2.4001/FORK.md`
    expect(notes).toContain('Blackfish is a fork of [Orca]')
    expect(notes).toContain(`[FORK.md](${blob})`)
    expect(notes).toContain(
      'Built on upstream Orca [v1.2.4](https://github.com/stablyai/orca/releases/tag/v1.2.4).'
    )
    expect(notes).toContain('5 cards, 2 other commits')
    expect(notes).toContain(`/compare/v1.2.3001...v1.2.4001`)
    const section = (title) =>
      (notes.split(`### ${title}\n\n`)[1]?.split('\n\n')[0] ?? '').trimEnd()
    expect(section('Security and approvals')).toBe(
      `- [BAD-20](${blob}?plain=1#L3) Widgets wait for a person before they change (2 commits)`
    )
    expect(section('Features')).toBe(`- [BAD-21](${blob}?plain=1#L4) Adds a colour picker`)
    expect(section('Fixes')).toBe(`- [BAD-22](${blob}?plain=1#L11) The crash on open is fixed`)
    expect(section('Other cards')).toBe('- BAD-23 Rename a module')
    const upstream = section('Upstream merge').split('\n')
    expect(upstream[0]).toBe(
      '- Merged upstream [v1.2.4](https://github.com/stablyai/orca/releases/tag/v1.2.4)'
    )
    expect(upstream[1]).toBe(`- [BAD-30](${blob}?plain=1#L6) Fork tests follow upstream v1.2.4`)
    const other = section('Other fork changes').split('\n')
    expect(other.map((line) => line.replace(/ \([0-9a-f]{11}\)$/, ''))).toEqual([
      '- Tidy the readme',
      '- Merge branch side'
    ])
    // First parent only: a merged branch shows as its merge commit.
    expect(notes).not.toContain('Side branch work')
    expect(notes.match(/BAD-20/g)).toHaveLength(1)
    expect(notes).not.toContain('upstream-only work')
    expect(notes).not.toContain('Hotfix')
    expect(notes).not.toContain('BAD-2 ')
    expect(notes).not.toMatch(/[^\n -~]/)
  })

  it('says so for the first release and for a rebuild of the previous commit', () => {
    const repo = setUp()
    const first = generateReleaseNotes({
      cwd: repo,
      tag: 'v1.2.3001',
      sha: git(repo, 'rev-parse', 'v1.2.3001'),
      repo: REPO,
      releases: ['v1.2.3001']
    })
    expect(first.previous).toBeNull()
    expect(first.notes).toContain('The first release under the fork version scheme')
    git(repo, 'tag', 'v1.2.4002', 'v1.2.4001')
    const rebuild = generateReleaseNotes({
      cwd: repo,
      tag: 'v1.2.4002',
      sha: git(repo, 'rev-parse', 'v1.2.4002'),
      repo: REPO,
      releases: ['v1.2.4001', 'v1.2.4002']
    })
    expect(rebuild.previous).toBe('v1.2.4001')
    expect(rebuild.notes).toContain('No fork commits since v1.2.4001')
  })
})

describe('the CLI', () => {
  function cli(repo, list, ...args) {
    const listFile = join(root, 'names.txt')
    writeFileSync(listFile, list)
    return spawnSync('node', [SCRIPT, '--tag', 'v1.2.4001', '--repo', REPO, ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, BLACKFISH_PRIVATE_NAMES_FILE: listFile }
    })
  }

  it('writes the notes when no private name is in them', () => {
    const repo = setUp()
    const out = join(root, 'notes.md')
    const result = cli(repo, '# none here\nzebrafish\n', '--out', out)
    expect(result.status).toBe(0)
  })

  it('refuses notes with a private name and prints only line numbers', () => {
    const repo = setUp()
    const result = cli(repo, 'widgets\n')
    expect(result.status).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toMatch(/^private names on lines \d+/)
    expect(result.stderr.toLowerCase()).not.toContain('widgets')
  })
})
