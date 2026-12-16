// Writes feeds/whats-new/changelog.json from Blackfish's GitHub releases plus the hand-written
// cards in feeds/highlights.json. Run before a deploy (pnpm feeds); the Worker bundles the file.
//
//   node scripts/build-feeds.mjs [--repo owner/name] [--check]
//
// --check exits 1 when the committed file differs from what the releases give now, without writing.
// GITHUB_TOKEN, when set, raises the API rate limit; the releases are public either way.
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const OUT = path.join(ROOT, 'feeds/whats-new/changelog.json')
const HIGHLIGHTS = path.join(ROOT, 'feeds/highlights.json')
const RELEASE_TAG = /^v(\d+\.\d+\.\d+)$/
const MAX_ENTRIES = 30

function argument(name, fallback) {
  const index = process.argv.indexOf(name)
  return index === -1 ? fallback : process.argv[index + 1]
}

/** One plain line from a release body: what it is built on and what changed (the paragraphs
 *  fork releases open with), else its first paragraph. */
export function summary(body) {
  const paragraphs = (body ?? '')
    .split(/\r?\n\s*\r?\n/)
    .map((part) => part.trim())
    .filter((part) => part && !part.startsWith('#'))
  const specific = paragraphs.filter((part) => /^(Built on|Changes since)\b/.test(part))
  const chosen = specific.length > 0 ? specific.join(' ') : (paragraphs[0] ?? '')
  const plain = chosen
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s*\(compare\)/g, '')
    .replace(/[`*_>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.length > 280 ? `${plain.slice(0, 279)}...` : plain
}

/** Changelog entries, newest first, in the shape fetchChangelog reads. */
export function changelogEntries(releases, highlights) {
  const entries = []
  for (const release of releases) {
    const match = RELEASE_TAG.exec(release.tag_name ?? '')
    if (!match || release.draft || release.prerelease) {
      continue
    }
    const version = match[1]
    const card = highlights[version] ?? {}
    entries.push({
      version,
      title: card.title ?? release.name ?? `Blackfish ${version}`,
      description: card.description ?? summary(release.body),
      ...(card.mediaUrl ? { mediaUrl: card.mediaUrl } : {}),
      releaseNotesUrl: card.releaseNotesUrl ?? release.html_url
    })
    if (entries.length >= MAX_ENTRIES) {
      break
    }
  }
  return entries
}

async function releases(repo) {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'blackfish-feeds' }
  if (process.env.GITHUB_TOKEN) {
    headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  }
  const response = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100`, { headers })
  if (!response.ok) {
    throw new Error(`GitHub releases: HTTP ${response.status}`)
  }
  return response.json()
}

async function main() {
  const repo = argument('--repo', 'saltyfireball/orca')
  const { highlights } = JSON.parse(readFileSync(HIGHLIGHTS, 'utf8'))
  const text = `${JSON.stringify(changelogEntries(await releases(repo), highlights), null, 2)}\n`
  if (process.argv.includes('--check')) {
    const current = readFileSync(OUT, 'utf8')
    if (current !== text) {
      console.error('feeds/whats-new/changelog.json is out of date: run pnpm feeds')
      process.exit(1)
    }
    return
  }
  writeFileSync(OUT, text)
  console.log(`wrote ${path.relative(process.cwd(), OUT)}`)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main()
}
