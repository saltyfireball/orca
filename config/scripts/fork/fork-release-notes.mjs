#!/usr/bin/env node
// BAD-1851: the notes of a fork release. They say what the fork is, the upstream version the release
// is built on, and every card landed since the previous fork release, read from the card keys
// (`BAD-123 `, older `SLRM-123 `) of the first-parent commits between the two. Fork commits land on
// main by fast-forward and upstream comes in as one merge commit, so the first-parent line holds
// the fork's own commits and the merges, never upstream's commits. Nothing here reads Linear: the
// text is commit subjects, which are public already, and FORK.md line links.
//
// node config/scripts/fork/fork-release-notes.mjs --tag vM.m.pNNN [--sha SHA] [--repo OWNER/NAME]
//   [--releases FILE] [--out FILE]
// --releases names a file with one fork release tag per line (the published ones); without it every
// fork version tag in the clone counts. The text is checked against the private-names list
// (check-private-names.mjs, BLACKFISH_PRIVATE_NAMES_FILE) before it is written: a hit exits 2 and
// prints only line numbers.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { findPrivateNames, parsePrivateNames } from './check-private-names.mjs'

const UPSTREAM_REPO = 'stablyai/orca'
const FORK_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)$/
const KEY_RE = /^((?:BAD|SLRM)-\d+)\b:?\s*/
const UPSTREAM_MERGE_RE = /^Merge upstream (v\d+\.\d+\.\d+)\b/
const MAX_SUBJECT = 300

export const INTRO =
  'Blackfish is a fork of [Orca](https://github.com/stablyai/orca) that merges each upstream ' +
  'release and adds its own changes on top. Actions that widen what agents may do (approvals, ' +
  'paired devices, guards, spending, person-only settings) wait for a person in the app instead ' +
  'of going through when an agent asks, and agents run no repository programs (git hooks, ' +
  'filters) in projects that are not trusted. It also adds paired servers, bot features and its ' +
  'own signed macOS builds.'

// Checked in order; a card goes in the first group its subject matches, else "Other cards".
export const GROUPS = [
  {
    title: 'Upstream merge',
    test: (s) =>
      /\bupstream v\d+\.\d+\.\d+\b/i.test(s) ||
      /\bv\d+\.\d+\.\d+ merge\b/i.test(s) ||
      /^Merge (upstream|fork\/main)\b/i.test(s)
  },
  {
    title: 'Security and approvals',
    test: (s) =>
      /\b(persons?|person's|approv\w*|refus\w*|guards?|owner|untrusted|trusted|secrets?|permissions?|hooks?|fsmonitor|private|signs?|signed|signing|held|holds?|waits? for a person|as an agent)\b/i.test(
        s
      )
  },
  {
    title: 'Fixes',
    test: (s) =>
      /\b(fix\w*|no longer|again|crash\w*|flak\w*|broken|instead of|regression|restores?)\b/i.test(
        s
      )
  },
  {
    title: 'Features',
    test: (s) => /\b(adds?|new|can|lets?|shows?|options?|settings?)\b/i.test(s)
  }
]

/** { major, minor, base, n } of a fork release tag (base is the upstream patch), or null. */
export function parseForkTag(tag) {
  const match = FORK_TAG_RE.exec(String(tag).trim())
  if (!match) {
    return null
  }
  const [major, minor, patch] = match.slice(1).map(Number)
  const n = patch % 1000
  return patch >= 1000 && n >= 1 ? { major, minor, base: Math.floor(patch / 1000), n } : null
}

function compareForkTags(a, b) {
  const x = parseForkTag(a)
  const y = parseForkTag(b)
  return x.major - y.major || x.minor - y.minor || x.base - y.base || x.n - y.n
}

/** The upstream tag a fork release is built on: v1.4.310001 -> v1.4.310. */
export function upstreamTagOf(tag) {
  const parsed = parseForkTag(tag)
  return parsed ? `v${parsed.major}.${parsed.minor}.${parsed.base}` : null
}

/**
 * The previous fork release of `tag`: the highest fork tag among `candidates` (other than `tag`)
 * whose commit is an ancestor of `sha`. A release cut later from an older commit is not one.
 */
export function previousForkRelease(tag, sha, candidates, isAncestor) {
  const sorted = candidates
    .filter((name) => name !== tag && parseForkTag(name))
    .sort((a, b) => compareForkTags(b, a))
  return sorted.find((name) => isAncestor(name, sha)) ?? null
}

/** The FORK.md line (1-based) that describes `key` best, or null. */
export function forkMdLine(forkMd, key) {
  const has = new RegExp(`(?<![A-Za-z0-9-])${key}(?![0-9])`)
  const lines = forkMd.split('\n')
  const ranks = [
    (line) => /^#+ /.test(line),
    (line) => /^\s*- \*\*/.test(line),
    (line) => !/^\d+\. `/.test(line),
    () => true
  ]
  for (const rank of ranks) {
    const index = lines.findIndex((line) => has.test(line) && rank(line))
    if (index !== -1) {
      return index + 1
    }
  }
  return null
}

function clip(text) {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > MAX_SUBJECT ? `${flat.slice(0, MAX_SUBJECT - 3)}...` : flat
}

/**
 * Cards and other commits of `commits` (oldest first: { sha, parents, subject }). A card with
 * several commits is one entry, under its first commit's subject.
 */
export function groupCommits(commits) {
  const cards = new Map()
  const merges = []
  const mergeWork = []
  const other = []
  for (const commit of commits) {
    const key = KEY_RE.exec(commit.subject)
    const upstream = UPSTREAM_MERGE_RE.exec(commit.subject)
    if (key) {
      const card = cards.get(key[1])
      if (card) {
        card.count += 1
      } else {
        cards.set(key[1], { key: key[1], subject: commit.subject.slice(key[0].length), count: 1 })
      }
    } else if (upstream && commit.parents.length > 1) {
      merges.push(upstream[1])
    } else if (GROUPS[0].test(commit.subject)) {
      mergeWork.push(commit)
    } else {
      other.push(commit)
    }
  }
  return { cards: [...cards.values()], merges, mergeWork, other }
}

/** The notes' markdown. */
export function buildReleaseNotes({ tag, sha, previous, commits, forkMd, repo }) {
  const blob = (ref) => `https://github.com/${repo}/blob/${ref}/FORK.md`
  const upstream = upstreamTagOf(tag)
  const out = [
    INTRO,
    '',
    `What each change does and why: [FORK.md](${blob(tag)}).`,
    '',
    `Built on upstream Orca [${upstream}](https://github.com/${UPSTREAM_REPO}/releases/tag/${upstream}).`
  ]
  if (!previous) {
    out.push(
      '',
      'The first release under the fork version scheme; FORK.md has the earlier history.'
    )
    return `${out.join('\n')}\n`
  }
  const { cards, merges, mergeWork, other } = groupCommits(commits)
  const unkeyed = mergeWork.length + other.length
  out.push(
    '',
    `Changes since [${previous}](https://github.com/${repo}/releases/tag/${previous}) ` +
      `([compare](https://github.com/${repo}/compare/${previous}...${tag})): ` +
      `${cards.length} ${cards.length === 1 ? 'card' : 'cards'}, ` +
      `${unkeyed} other ${unkeyed === 1 ? 'commit' : 'commits'}.`
  )
  const sections = new Map([...GROUPS.map((g) => [g.title, []]), ['Other cards', []]])
  for (const card of cards) {
    const group = GROUPS.find((g) => g.test(card.subject))?.title ?? 'Other cards'
    const line = forkMdLine(forkMd, card.key)
    const label = line ? `[${card.key}](${blob(tag)}?plain=1#L${line})` : card.key
    const more = card.count > 1 ? ` (${card.count} commits)` : ''
    sections.get(group).push(`- ${label} ${clip(card.subject)}${more}`)
  }
  const plain = (c) => `- ${clip(c.subject)} (${c.sha.slice(0, 11)})`
  sections
    .get('Upstream merge')
    .unshift(
      ...merges.map(
        (v) => `- Merged upstream [${v}](https://github.com/${UPSTREAM_REPO}/releases/tag/${v})`
      ),
      ...mergeWork.map(plain)
    )
  sections.set('Other fork changes', other.map(plain))
  const order = [
    'Security and approvals',
    'Features',
    'Fixes',
    'Other cards',
    'Upstream merge',
    'Other fork changes'
  ]
  for (const title of order) {
    const lines = sections.get(title)
    if (lines.length > 0) {
      out.push('', `### ${title}`, '', ...lines)
    }
  }
  if (cards.length === 0 && merges.length === 0 && unkeyed === 0) {
    out.push('', `No fork commits since ${previous}; this release rebuilds ${sha.slice(0, 11)}.`)
  }
  return `${out.join('\n')}\n`
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
}

/** First-parent commits of from..to, oldest first. */
export function readCommits(cwd, from, to) {
  const raw = git(
    cwd,
    'log',
    '--first-parent',
    '--reverse',
    '--format=%H%x1f%P%x1f%s%x1e',
    `${from}..${to}`
  )
  return raw
    .split('\x1e')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [sha, parents, subject] = entry.split('\x1f')
      return { sha, parents: parents.split(' ').filter(Boolean), subject }
    })
}

/** The notes for `tag` at `sha` in the clone at `cwd`. */
export function generateReleaseNotes({ cwd, tag, sha, repo, releases }) {
  const candidates = releases ?? git(cwd, 'tag', '-l', 'v*').split('\n').filter(Boolean)
  const isAncestor = (name, to) => {
    try {
      git(cwd, 'merge-base', '--is-ancestor', `refs/tags/${name}`, to)
      return true
    } catch {
      return false
    }
  }
  const previous = previousForkRelease(tag, sha, candidates, isAncestor)
  const commits = previous ? readCommits(cwd, `refs/tags/${previous}`, sha) : []
  const forkMd = git(cwd, 'show', `${sha}:FORK.md`)
  return { previous, notes: buildReleaseNotes({ tag, sha, previous, commits, forkMd, repo }) }
}

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) {
      throw new Error(`Bad argument ${argv[i]}`)
    }
    args[argv[i].slice(2)] = argv[i + 1]
  }
  return args
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!parseForkTag(args.tag)) {
    console.error('--tag must be a fork release tag such as v1.4.310001')
    return 1
  }
  const cwd = process.cwd()
  const sha = git(cwd, 'rev-parse', `${args.sha ?? `refs/tags/${args.tag}`}^{commit}`).trim()
  const releases = args.releases
    ? readFileSync(args.releases, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
    : undefined
  const repo = args.repo ?? 'saltyfireball/orca'
  const { notes } = generateReleaseNotes({ cwd, tag: args.tag, sha, repo, releases })
  const listPath =
    process.env.BLACKFISH_PRIVATE_NAMES_FILE ??
    path.join(homedir(), '.config', 'blackfish', 'private-names.txt')
  if (existsSync(listPath)) {
    const hits = findPrivateNames(parsePrivateNames(readFileSync(listPath, 'utf8')), {
      notes
    })
    if (hits.length > 0) {
      console.error(`private names on lines ${hits.map((h) => h.split(':')[1]).join(', ')}`)
      return 2
    }
  } else {
    console.error(`private-names check skipped: no list at ${listPath}`)
  }
  if (args.out) {
    writeFileSync(args.out, notes)
  } else {
    process.stdout.write(notes)
  }
  return 0
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exit(main())
}
