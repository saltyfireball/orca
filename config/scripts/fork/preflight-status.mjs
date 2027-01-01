#!/usr/bin/env node
// BAD-1981: the release preflight's commit statuses on GitHub. Each machine that runs part of the
// preflight sets its own context, blackfish/preflight/<role> (linux, mac), on the commit it checked;
// after each one the combined context blackfish/preflight is worked out again from every role
// (BLACKFISH_PREFLIGHT_ROLES, default linux,mac): failure when any role failed, success when all
// passed, else pending. BAD-2055: only role statuses set by the account that sets the combined one
// count, so a role success posted with another token is never combined in. A failed status is what
// the owner's CI-failure automation sees. BAD-2390: GitHub's list can be behind a post, so a report
// counts its own posts whatever the list shows, and each later lane pass over a checked commit sets
// a combined status that does not match its roles again (repairCombined).
//
//   node config/scripts/fork/preflight-status.mjs report --sha SHA --role ROLE --state STATE [--description TEXT]
//   node config/scripts/fork/preflight-status.mjs gate --sha SHA --login LOGIN [--repo-slug OWNER/REPO] [--skip-by ACTOR]
//
// `gate` exits 1 unless the newest blackfish/preflight status on SHA is success and was set by
// LOGIN, the account the preflight machines post as (BAD-2005: anyone with commit status write,
// such as a workflow token or another collaborator, could otherwise post success): Fork sync's
// release run calls it in its first job, and the release dispatcher checks the same before
// dispatching. BAD-2055: LOGIN must be an account of its own: empty, or the owner of OWNER/REPO, fails
// the gate naming the repository variable BLACKFISH_PREFLIGHT_LOGIN. It needs only Node and gh (GH_TOKEN), no install, so it runs on any runner.
// BAD-2019: the gate runs on every release run; the one way past it is `--skip-by ACTOR` (fork-sync's
// skip_preflight input), which reads no status and leaves a warning naming ACTOR and the commit in the
// run's log and summary.
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const PREFLIGHT_CONTEXT = 'blackfish/preflight'
export const PREFLIGHT_ROLES = ['linux', 'mac']
/** Same repository as the dev builds (dev-build.mjs DEV_RELEASE_REPO). */
export const DEFAULT_STATUS_REPO = 'saltyfireball/orca'
const STATES = ['pending', 'success', 'failure', 'error']
/** GitHub's limit on a status description. */
const DESCRIPTION_MAX = 140

export const roleContext = (role) => `${PREFLIGHT_CONTEXT}/${role}`

/** The roles the combined status waits for. */
export function preflightRoles(env = process.env) {
  const named = (env.BLACKFISH_PREFLIGHT_ROLES ?? '')
    .split(',')
    .map((role) => role.trim())
    .filter(Boolean)
  const roles = named.length > 0 ? named : PREFLIGHT_ROLES
  for (const role of roles) {
    if (!/^[a-z0-9-]+$/.test(role)) {
      throw new Error(`Bad preflight role ${JSON.stringify(role)}`)
    }
  }
  return roles
}

export function shortDescription(text) {
  const flat = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return flat.length > DESCRIPTION_MAX ? `${flat.slice(0, DESCRIPTION_MAX - 3)}...` : flat
}

const sameLogin = (a, b) => Boolean(a && b) && a.toLowerCase() === b.toLowerCase()

/** The newest status of `context` that `account` set; `statuses` is the history, newest first. */
const newestBy = (statuses, context, account) =>
  statuses.find((status) => status.context === context && sameLogin(status.creator?.login, account))

/** The combined status from the role statuses `account` set (BAD-2055: any other's is ignored). */
export function aggregate(statuses, roles, account) {
  const byContext = new Map(
    roles.map((role) => [roleContext(role), newestBy(statuses, roleContext(role), account)])
  )
  const stateOf = (role) => byContext.get(roleContext(role))?.state
  const failed = roles.filter((role) => ['failure', 'error'].includes(stateOf(role)))
  if (failed.length > 0) {
    const first = byContext.get(roleContext(failed[0]))
    return {
      state: 'failure',
      description: shortDescription(`${failed[0]}: ${first.description ?? 'failed'}`)
    }
  }
  const waiting = roles.filter((role) => stateOf(role) !== 'success')
  if (waiting.length > 0) {
    return { state: 'pending', description: `waiting for ${waiting.join(', ')}` }
  }
  return { state: 'success', description: `${roles.join(', ')} passed` }
}

/**
 * Whether a release may build SHA, with the line that says why not. `statuses` is the commit's
 * status history, newest first (readStatusHistory), so each entry names its creator; only the
 * newest blackfish/preflight status counts, and only when `login` set it (BAD-2005).
 */
export function gateVerdict(statuses, sha, login) {
  if (!login?.trim()) {
    throw new Error('The gate needs --login, the account the release preflight posts its status as')
  }
  const status = statuses.find((entry) => entry.context === PREFLIGHT_CONTEXT)
  if (!status) {
    return {
      ok: false,
      message: `No ${PREFLIGHT_CONTEXT} status on ${sha}: the release preflight has not run on this commit yet (FORK.md, Release preflight). Wait for it, or land a newer commit.`
    }
  }
  const setBy = status.creator?.login ?? 'an unknown account'
  if (setBy.toLowerCase() !== login.trim().toLowerCase()) {
    return {
      ok: false,
      message: `${PREFLIGHT_CONTEXT} ${status.state} on ${sha} was set by ${setBy}, not by ${login.trim()}, the account the release preflight posts as: only the preflight's own status lets a release through (FORK.md, Release preflight).`
    }
  }
  if (status.state !== 'success') {
    return {
      ok: false,
      message:
        `${PREFLIGHT_CONTEXT} is ${status.state} on ${sha}: ${status.description ?? ''}`.trim()
    }
  }
  return {
    ok: true,
    message: `${PREFLIGHT_CONTEXT} passed on ${sha}, set by ${setBy}: ${status.description ?? ''}`
  }
}

/**
 * Why `login` cannot be the preflight's account on `slug`, or null (BAD-2055). The owner's token is
 * held by whatever works on the repository, so a status the owner set proves nothing.
 */
export function gateLoginProblem(login, slug) {
  const named = login?.trim() ?? ''
  const fix =
    "Set the repository variable BLACKFISH_PREFLIGHT_LOGIN to the preflight's own account, the one whose token is BLACKFISH_PREFLIGHT_GH_TOKEN on the preflight machines (FORK.md, Release preflight)."
  if (!named) {
    return `BLACKFISH_PREFLIGHT_LOGIN is not set, so no account's ${PREFLIGHT_CONTEXT} status counts. ${fix}`
  }
  const owner = slug.split('/')[0]
  if (named.toLowerCase() === owner.toLowerCase()) {
    return `BLACKFISH_PREFLIGHT_LOGIN names ${named}, the repository's owner: anything holding the owner's token could pass the gate. ${fix}`
  }
  return null
}

/** The line a skipped gate leaves in the run's log and summary (BAD-2019). */
export function skipNotice(sha, actor) {
  return `The release preflight gate was skipped for ${sha} by ${actor} (skip_preflight): this release is built without checking ${PREFLIGHT_CONTEXT}.`
}

/**
 * gh's env: BLACKFISH_PREFLIGHT_GH_TOKEN, when set, is the token for the statuses (it needs commit
 * status write), so a lane whose GH_TOKEN may only publish releases can still report.
 */
export function ghEnv(env = process.env) {
  const token = env.BLACKFISH_PREFLIGHT_GH_TOKEN?.trim()
  return token ? { ...env, GH_TOKEN: token } : env
}

function ghJson(args) {
  return JSON.parse(
    execFileSync('gh', args, {
      encoding: 'utf8',
      env: ghEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024
    })
  )
}

function checkSha(sha) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) {
    throw new Error(`Expected a full commit sha, got ${JSON.stringify(sha)}`)
  }
}

/** Every status on SHA, newest first, each with its creator (the combined endpoint has none). */
export function readStatusHistory(slug, sha, gh = ghJson) {
  checkSha(sha)
  return gh(['api', `repos/${slug}/commits/${sha}/statuses?per_page=100`]) ?? []
}

export function postStatus(slug, sha, { context, state, description }, gh = ghJson) {
  checkSha(sha)
  if (!STATES.includes(state)) {
    throw new Error(`Bad status state ${JSON.stringify(state)}`)
  }
  return gh([
    'api',
    '-X',
    'POST',
    `repos/${slug}/statuses/${sha}`,
    '-f',
    `state=${state}`,
    '-f',
    `context=${context}`,
    '-f',
    `description=${shortDescription(description)}`
  ])
}

/** The history with the posts of ours it does not show yet on top (BAD-2390: the list can be behind). */
const withOwnPosts = (statuses, own) => [
  ...own.filter((post) => !statuses.some((status) => status.id === post.id)).toReversed(),
  ...statuses
]

/** The combined status `account`'s roles ask for, and the newest one when it is not that. */
function combinedCheck(statuses, roles, account) {
  const wanted = aggregate(statuses, roles, account)
  const current = statuses.find((entry) => entry.context === PREFLIGHT_CONTEXT)
  const matches =
    sameLogin(current?.creator?.login, account) &&
    current.state === wanted.state &&
    current.description === wanted.description
  return { wanted, current, matches }
}

/**
 * Sets one role's status, then the combined one. Two machines finishing together could each read
 * the other's role as still pending, so the combined status is read back and set again until it
 * matches what the role statuses say (three rounds at most). The account whose role statuses count is
 * the one GitHub names as this post's creator (BAD-2055): the gate takes the combined status only from
 * BLACKFISH_PREFLIGHT_LOGIN, so what it passes was combined from that account's statuses alone.
 */
export function reportRole({ slug, sha, role, state, description, roles, gh = ghJson }) {
  const posted = postStatus(slug, sha, { context: roleContext(role), state, description }, gh)
  const account = posted?.creator?.login
  if (!account) {
    throw new Error(
      `GitHub did not name the account that set ${roleContext(role)}, so ${PREFLIGHT_CONTEXT} is not set`
    )
  }
  const own = [posted]
  let combined = null
  for (let round = 0; round < 3; round += 1) {
    const statuses = withOwnPosts(readStatusHistory(slug, sha, gh), own)
    const { wanted, matches } = combinedCheck(statuses, roles, account)
    if (matches) {
      return wanted
    }
    own.push(postStatus(slug, sha, { context: PREFLIGHT_CONTEXT, ...wanted }, gh))
    combined = wanted
  }
  return combined
}

/** The account this machine posts as: BLACKFISH_PREFLIGHT_LOGIN where its token cannot read /user (an app's). */
export function preflightAccount({ gh = ghJson, env = process.env } = {}) {
  return env.BLACKFISH_PREFLIGHT_LOGIN?.trim() || gh(['api', 'user']).login
}

/**
 * Sets the combined status again when it is not what `account`'s role statuses say (BAD-2390), for a
 * commit already checked: one read, and a post only on a mismatch. Returns { from, to } or null; a
 * commit with no role status of the account's has nothing to repair.
 */
export function repairCombined({ slug, sha, roles, account, gh = ghJson }) {
  const statuses = readStatusHistory(slug, sha, gh)
  if (!roles.some((role) => newestBy(statuses, roleContext(role), account))) {
    return null
  }
  const { wanted, current, matches } = combinedCheck(statuses, roles, account)
  if (matches) {
    return null
  }
  postStatus(slug, sha, { context: PREFLIGHT_CONTEXT, ...wanted }, gh)
  return { from: current?.state ?? 'unset', to: wanted.state }
}

/**
 * Whether this machine's account set `role` to success on SHA (BAD-2055), so a lane never skips its
 * run over a success another account posted.
 */
export function rolePassed({ slug, sha, role, gh = ghJson, env = process.env }) {
  const account = preflightAccount({ gh, env })
  const statuses = readStatusHistory(slug, sha, gh)
  return newestBy(statuses, roleContext(role), account)?.state === 'success'
}

export function parseArgs(argv) {
  const [command, ...rest] = argv
  if (!['report', 'gate'].includes(command)) {
    throw new Error('Usage: preflight-status.mjs report|gate --sha SHA [options]')
  }
  const options = {
    command,
    sha: null,
    role: null,
    state: null,
    description: '',
    slug: null,
    login: null,
    skipBy: null
  }
  const keys = {
    '--sha': 'sha',
    '--role': 'role',
    '--state': 'state',
    '--description': 'description',
    '--repo-slug': 'slug',
    '--login': 'login',
    '--skip-by': 'skipBy'
  }
  for (let index = 0; index < rest.length; index += 2) {
    const key = keys[rest[index]]
    if (!key) {
      throw new Error(`Unknown argument "${rest[index]}"`)
    }
    if (rest[index + 1] === undefined) {
      throw new Error(`${rest[index]} needs a value`)
    }
    options[key] = rest[index + 1]
  }
  checkSha(options.sha)
  options.slug ??= process.env.BLACKFISH_PREFLIGHT_REPO || DEFAULT_STATUS_REPO
  if (!/^[\w.-]+\/[\w.-]+$/.test(options.slug)) {
    throw new Error(`Bad repository ${JSON.stringify(options.slug)}`)
  }
  // An empty login is the unset variable, which the gate itself refuses by name (gateLoginProblem).
  if (command === 'gate' && !/^([A-Za-z0-9][A-Za-z0-9-]*(\[bot\])?)?$/.test(options.login ?? ' ')) {
    throw new Error(
      `gate needs --login, the account the release preflight posts as, got ${JSON.stringify(options.login)}`
    )
  }
  if (options.skipBy !== null && (command !== 'gate' || !options.skipBy.trim())) {
    throw new Error('--skip-by names who skipped the gate, and only for gate')
  }
  if (command === 'report' && (!options.role || !STATES.includes(options.state))) {
    throw new Error('report needs --role and --state pending|success|failure|error')
  }
  return options
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try {
    const options = parseArgs(process.argv.slice(2))
    if (options.command === 'gate' && options.skipBy) {
      const notice = skipNotice(options.sha, options.skipBy.trim())
      console.log(`::warning::${notice}`)
      if (process.env.GITHUB_STEP_SUMMARY) {
        appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${notice}\n`)
      }
    } else if (options.command === 'gate') {
      const problem = gateLoginProblem(options.login, options.slug)
      const verdict = problem
        ? { ok: false, message: problem }
        : gateVerdict(readStatusHistory(options.slug, options.sha), options.sha, options.login)
      console.log(verdict.ok ? verdict.message : `::error::${verdict.message}`)
      process.exitCode = verdict.ok ? 0 : 1
    } else {
      const combined = reportRole({ ...options, roles: preflightRoles() })
      console.log(
        `${roleContext(options.role)} ${options.state}; ${PREFLIGHT_CONTEXT} ${combined?.state}`
      )
    }
  } catch (error) {
    console.error(`[preflight-status] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
