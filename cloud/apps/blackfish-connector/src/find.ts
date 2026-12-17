// BAD-1938. find (action-messages.ts): what a person or bot wrote as a ref. This cloud finds GitHub
// repositories, which is what a rule's in= and a run wait (github.workflow_finished run=<link>) name:
// owner/name, a repository link or any link inside it (a run's), or a github: ref. It looks in the
// GitHub installations the calling host's account owns, as the GitHub App. Anything else is
// refused in words that say what this cloud does not find yet, so the CLI can say so.
import { z } from 'zod'
import { formatConnectorRef, parseConnectorRef } from '../../../packages/connector-contract/src/action-messages'
import { installationsOf, type HostIdentity } from './directory'
import { sourceUrl, type Env } from './env'
import { installationToken, PostUnavailable, USER_AGENT } from './posting'

export type FindAnswer =
  | { ok: true; matches: { ref: string; label: string; exact: true; key: string }[] }
  | { ok: false; refusal: string; message: string }

// The owner/name a repository's name or link starts with (as the desktop's connector-ref-resolution.ts reads it).
const GITHUB_REPO = /^(?:https?:\/\/(?:www\.)?github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[#/?]|$)/i

const Repo = z.object({ id: z.number().int().positive(), full_name: z.string().regex(/^[^/]+\/[^/]+$/) })

const lacking = (input: string): FindAnswer => ({
  ok: false,
  refusal: 'unsupported',
  message: `Blackfish Cloud finds only GitHub repositories so far (owner/name, a repository or run link, or a github: ref); it can't look up "${input}" yet. Name it by its ref instead.`
})

async function repoAt(env: Env, installationId: string, path: string): Promise<z.infer<typeof Repo> | null> {
  const token = await installationToken(env, installationId)
  const response = await fetch(`${sourceUrl(env, 'githubApi')}${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': USER_AGENT },
    signal: AbortSignal.timeout(15_000)
  })
  if (response.status === 404 || response.status === 403) {
    await response.body?.cancel()
    return null
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new PostUnavailable(`GitHub answered ${response.status}`)
  }
  const parsed = Repo.safeParse(await response.json())
  return parsed.success ? parsed.data : null
}

/** One exact match per installation of the account that reaches the repository; none when no one does. */
export async function find(env: Env, host: HostIdentity, input: string | undefined, of: string | undefined): Promise<FindAnswer> {
  const raw = (input ?? '').trim()
  if (!raw || (of !== undefined && of !== 'place')) {
    return lacking(raw)
  }
  const installations = (await installationsOf(env.DB, host.accountId)).filter((row) => row.source === 'github').map((row) => row.workspaceId)
  const asRef = parseConnectorRef(raw)
  if (asRef) {
    // A whole repository only: a thread or message is a subject, which this cloud does not find yet.
    if (asRef.source !== 'github' || asRef.threadId || asRef.messageId || !/^\d{1,32}$/.test(asRef.containerId)) {
      return lacking(raw)
    }
    const path = `/repositories/${encodeURIComponent(asRef.containerId)}`
    if (installations.includes(asRef.workspaceId)) {
      const repo = await repoAt(env, asRef.workspaceId, path)
      return { ok: true, matches: repo ? [match(asRef.workspaceId, repo)] : [] }
    }
    // BAD-1941. Another app's installation (a rule saved under another cloud provider, or before a
    // reinstall): the repository id stays, so it is found by that id in this account's installations.
    return { ok: true, matches: await foundIn(env, installations, path) }
  }
  const named = GITHUB_REPO.exec(raw)
  if (!named) {
    return lacking(raw)
  }
  return { ok: true, matches: await foundIn(env, installations, `/repos/${encodeURIComponent(named[1]!)}/${encodeURIComponent(named[2]!)}`) }
}

async function foundIn(env: Env, installations: readonly string[], path: string) {
  const found = await Promise.all(installations.map(async (installationId) => ({ installationId, repo: await repoAt(env, installationId, path) })))
  return found.flatMap(({ installationId, repo }) => (repo ? [match(installationId, repo)] : []))
}

function match(installationId: string, repo: z.infer<typeof Repo>) {
  return {
    ref: formatConnectorRef({ source: 'github', workspaceId: installationId, containerId: String(repo.id) }),
    label: repo.full_name,
    exact: true as const,
    key: repo.full_name
  }
}
