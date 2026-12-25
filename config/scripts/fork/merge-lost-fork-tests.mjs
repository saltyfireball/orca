// BAD-2132: names the fork's test lines an upstream merge dropped. Upstream v1.4.323 removed about
// 5,700 test files; the fork had edited 17 of them, and the merge took those edits without a word.
// Run it on the merged tree before it lands:
//
//   node config/scripts/fork/merge-lost-fork-tests.mjs <fork main before the merge> [merged]
//
// Exits 1 while it lists anything: each listed line covered a fork hook, or fed one, so undo that
// hook, see whether a test still fails, and give it one in a fork test folder when none does.
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/

/** The lines a zero-context diff of one file adds, without imports and bare punctuation. */
function addedLines(diff) {
  return diff
    .split('\n')
    .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
    .map((line) => line.slice(1).trim())
    .filter((line) => /[a-z0-9]/i.test(line) && !/^(?:import\b|\} from )/.test(line))
}

/**
 * `files` are the test files the fork added or changed: `{ file, own, added }`. `read` returns a
 * file's text on the merged tree or null; `sameName` lists the merged paths with a file's base name.
 */
function lostForkTestLines({ files, read, sameName }) {
  const lost = []
  for (const { file, own, added } of files) {
    const text = read(file)
    if (text !== null) {
      // The fork's own file is edited on purpose to follow upstream.
      const lines = own ? [] : added.filter((line) => !text.includes(line))
      if (lines.length > 0) {
        lost.push({ file, removed: false, lines })
      }
      continue
    }
    // A moved file is judged where it went.
    const [nearest] = sameName(file)
      .map((to) => {
        const moved = read(to) ?? ''
        return { to, lines: added.filter((line) => !moved.includes(line)) }
      })
      .sort((a, b) => a.lines.length - b.lines.length)
    if (!nearest || nearest.lines.length === added.length) {
      lost.push({ file, removed: true, lines: added })
    } else if (nearest.lines.length > 0) {
      lost.push({ file: nearest.to, removed: false, lines: nearest.lines })
    }
  }
  return lost
}

/** The newest upstream release in `tags`; a fork release adds three digits to the patch. */
function newestUpstreamTag(tags) {
  const byVersion = new Intl.Collator('en', { numeric: true })
  return tags
    .filter((tag) => /^v\d+\.\d+\.\d{1,3}$/.test(tag))
    .sort(byVersion.compare)
    .at(-1)
}

export function lostInMerge(root, before, merged = 'HEAD') {
  const git = (...args) =>
    execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      maxBuffer: 1024 ** 3,
      stdio: ['ignore', 'pipe', 'pipe']
    })
  // Not the merge base: upstream tags a side commit that carries its own picks.
  const base = newestUpstreamTag(git('tag', '--merged', before).split('\n'))
  if (!base) {
    throw new Error(`no upstream release tag is merged in ${before}; fetch upstream's tags`)
  }
  const mergedFiles = git('ls-tree', '-r', '-z', '--name-only', merged).split('\0').filter(Boolean)
  const present = new Set(mergedFiles)
  const byName = Map.groupBy(mergedFiles, (file) => path.posix.basename(file))
  const status = git(
    'diff',
    '--no-renames',
    '--diff-filter=AM',
    '--name-status',
    '-z',
    base,
    before
  )
    .split('\0')
    .filter(Boolean)
  const files = []
  for (let i = 0; i + 1 < status.length; i += 2) {
    const [own, file] = [status[i] === 'A', status[i + 1]]
    if (TEST_FILE.test(file) && !(own && present.has(file))) {
      const diff = git('diff', '--no-renames', '-U0', base, before, '--', file)
      files.push({ file, own, added: addedLines(diff) })
    }
  }
  return lostForkTestLines({
    files,
    read: (file) => (present.has(file) ? git('show', `${merged}:${file}`) : null),
    sameName: (file) => byName.get(path.posix.basename(file)) ?? []
  })
}

function main(args, root = process.cwd()) {
  const [before, merged] = args
  if (!before) {
    process.stderr.write('usage: merge-lost-fork-tests.mjs <fork main before the merge> [merged]\n')
    return 2
  }
  const lost = lostInMerge(root, before, merged)
  for (const { file, removed, lines } of lost) {
    process.stdout.write(
      `${file}: ${removed ? 'removed, with' : 'kept, but lost'} ${lines.length} fork line(s)\n`
    )
    process.stdout.write(lines.map((line) => `    ${line}\n`).join(''))
  }
  process.stdout.write(`fork test lines lost: ${lost.length} file(s)\n`)
  return lost.length > 0 ? 1 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2))
}
