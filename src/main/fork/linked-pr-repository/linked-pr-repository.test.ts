// BAD-2254: a linked number that upstream and the fork both have, through the panel's own lookup in a
// real checkout. Only gh is stood in for.
import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import { fixtureGit } from '../../github/client/lookup/tracked-upstream-worktrees.test-support'

type Pull = { ref: string; owner: string } | 'forbidden' | 'down'
const github = vi.hoisted((): { pulls: Record<string, Pull>; asked: string[] } => ({
  pulls: {},
  asked: []
}))

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: async (args: string[]) => {
    const fail = (stderr: string) => Object.assign(new Error('gh failed'), { stderr })
    const [, repo, number] = /^repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/.exec(args[1]) ?? []
    if (!repo) {
      throw fail('unavailable')
    }
    github.asked.push(repo)
    const pull = github.pulls[repo]
    if (!pull) {
      throw fail('gh: Not Found (HTTP 404)')
    }
    if (typeof pull === 'string') {
      throw fail(
        pull === 'down'
          ? 'gh: Service Unavailable (HTTP 503)'
          : 'gh: Resource not accessible by personal access token (HTTP 403)'
      )
    }
    const body = {
      number: Number(number),
      title: `${repo} ${number}`,
      state: 'open',
      html_url: `https://github.com/${repo}/pull/${number}`,
      base: { ref: 'main' },
      head: {
        ref: pull.ref,
        sha: 'a'.repeat(40),
        repo: { name: 'app', owner: { login: pull.owner } }
      }
    }
    return { stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(body)}`, stderr: '' }
  }
}))

import { getPRForBranchOutcome } from '../../github/client/lookup/pr-for-branch-outcome'

const roots: string[] = []
beforeEach(() => {
  github.pulls = {}
  github.asked = []
})
afterEach(() => removeTempDirs(roots.splice(0)))

/** A checkout on branch `work`, pushed to `pushedTo`. */
async function checkout(remotes: Record<string, string>, pushedTo: string): Promise<string> {
  const repo = await realpath(await mkdtemp(join(tmpdir(), 'orca-linked-pr-')))
  roots.push(repo)
  const git = (...args: string[]) => fixtureGit(repo, ...args)
  git('init', '--quiet')
  git('symbolic-ref', 'HEAD', 'refs/heads/work')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.hooksPath', join(repo, 'no-hooks'))
  git('commit', '--quiet', '--allow-empty', '-m', 'work')
  for (const [name, slug] of Object.entries(remotes)) {
    git('remote', 'add', name, `https://github.com/${slug}.git`)
  }
  git('update-ref', `refs/remotes/${pushedTo}/work`, 'HEAD')
  return repo
}

const shown = async (repo: string, linkedPRUrl?: string) => {
  const outcome = await getPRForBranchOutcome(repo, 'work', 12, null, null, { linkedPRUrl })
  return outcome.kind === 'found' ? outcome.pr.url.replace('https://github.com/', '') : outcome.kind
}
const upstreams = { ref: 'their-fix', owner: 'someone' }
const forks = { ref: 'work', owner: 'dev' }

it.each([
  ['the fork is origin', { upstream: 'acme/app', origin: 'dev/app' }, 'origin'],
  ['the fork is another remote', { origin: 'acme/app', mine: 'dev/app' }, 'mine']
])('shows the pull request of the branch when %s', async (_name, remotes, pushedTo) => {
  const repo = await checkout(remotes, pushedTo)
  github.pulls = { 'acme/app': upstreams, 'dev/app': forks }
  expect(await shown(repo)).toBe('dev/app/pull/12')
  // A saved link names its repository, whatever the branch.
  expect(await shown(repo, 'https://github.com/acme/app/pull/12')).toBe('acme/app/pull/12')
})

it('keeps the upstream one when it is the only one, or neither is of the branch', async () => {
  const repo = await checkout({ upstream: 'acme/app', origin: 'dev/app' }, 'origin')
  github.pulls = { 'acme/app': upstreams }
  expect(await shown(repo)).toBe('acme/app/pull/12')
  github.pulls = { 'acme/app': upstreams, 'dev/app': { ref: 'other', owner: 'dev' } }
  expect(await shown(repo)).toBe('acme/app/pull/12')
  // A stranger's branch of the same name is not this workspace's.
  github.pulls = { 'acme/app': { ref: 'work', owner: 'someone' }, 'dev/app': forks }
  expect(await shown(repo)).toBe('dev/app/pull/12')
})

it('asks no second repository for one opened from the fork in upstream, or with one remote', async () => {
  const fork = await checkout({ upstream: 'acme/app', origin: 'dev/app' }, 'origin')
  github.pulls = { 'acme/app': forks, 'dev/app': forks }
  expect(await shown(fork)).toBe('acme/app/pull/12')
  const single = await checkout({ origin: 'acme/app' }, 'origin')
  github.pulls = { 'acme/app': upstreams }
  expect(await shown(single)).toBe('acme/app/pull/12')
  expect(github.asked).not.toContain('dev/app')
})

it('does not fall back to upstream while the fork cannot answer', async () => {
  const repo = await checkout({ upstream: 'acme/app', origin: 'dev/app' }, 'origin')
  github.pulls = { 'acme/app': upstreams, 'dev/app': 'down' }
  expect(await shown(repo)).toBe('upstream-error')
  github.pulls = { 'acme/app': upstreams, 'dev/app': 'forbidden' }
  expect(await shown(repo)).toBe('acme/app/pull/12')
})
