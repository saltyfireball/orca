// BAD-1226: worker retry holds a lost or exited worker only by its exit kind, so every place that
// builds such a stop must name one. A stop with none reads as a crash and is retried, which is how a
// chat worker a person closed came to be restarted. This reads the source for every object literal
// with `reason: 'lost'` or `reason: 'exited'` and fails on one that carries no `exitKind`, so the
// next producer (an upstream merge included) is caught here instead of becoming a retry.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..', '..', '..', '..')
const SCANNED = ['src/main', 'src/shared']
const STOP_REASON = /\breason:\s*'(lost|exited)'(?!\s*\|)/g

/** Matches that are no worker stop, by file, each with why. */
const NOT_A_WORKER_STOP: Record<string, string> = {
  // A paused output producer resuming after its session exited.
  'src/main/daemon/sessions/session.ts': 'producerPause.release reason'
}

/** The producers known when this was written; the scan must still find each of them. */
const KNOWN_PRODUCERS = [
  'src/main/runtime/orchestration/workers/turn-stops/chat-worker-provider-death.ts',
  'src/main/runtime/terminal/lifecycle/pty-exit-worker-observation.ts',
  'src/main/runtime/orchestration/workers/turn-stops/restart-worker-stop-report.ts',
  'src/main/runtime/orchestration/terminal-authority/runtime-legacy-worker-terminal-recovery-persistence.ts'
]

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : sourceFiles(path)
    }
    return /\.tsx?$/.test(entry.name) &&
      !/\.test(-support)?\.tsx?$|\.test-fixture\.ts$/.test(entry.name)
      ? [path]
      : []
  })
}

/** The object literal around `at`: back to its unmatched `{`, forward to the matching `}`. */
function enclosingLiteral(text: string, at: number): string {
  let depth = 0
  let start = at
  for (; start >= 0; start--) {
    const char = text[start]
    if (char === '}') {
      depth++
    } else if (char === '{') {
      if (depth === 0) {
        break
      }
      depth--
    }
  }
  depth = 0
  let end = start
  for (; end < text.length; end++) {
    const char = text[end]
    if (char === '{') {
      depth++
    } else if (char === '}') {
      depth--
      if (depth === 0) {
        break
      }
    }
  }
  return text.slice(start, end + 1)
}

function scanStopProducers() {
  const found: {
    file: string
    line: number
    reason: string
    hasExitKind: boolean
  }[] = []
  for (const dir of SCANNED) {
    for (const path of sourceFiles(join(ROOT, dir))) {
      const file = relative(ROOT, path).split('\\').join('/')
      if (NOT_A_WORKER_STOP[file]) {
        continue
      }
      const text = readFileSync(path, 'utf8')
      for (const match of text.matchAll(STOP_REASON)) {
        const at = match.index ?? 0
        found.push({
          file,
          line: text.slice(0, at).split('\n').length,
          reason: match[1] ?? '',
          hasExitKind: /\bexitKind\b/.test(enclosingLiteral(text, at))
        })
      }
    }
  }
  return found
}

describe('producers of a lost or exited worker stop', () => {
  const producers = scanStopProducers()

  it('finds every known producer', () => {
    const files = new Set(producers.map(({ file }) => file))
    expect(KNOWN_PRODUCERS.filter((file) => !files.has(file))).toEqual([])
  })

  it('gives each an exit kind, so worker retry can tell a close from a crash', () => {
    expect(
      producers
        .filter(({ hasExitKind }) => !hasExitKind)
        .map(({ file, line, reason }) => `${file}:${line} reason '${reason}'`)
    ).toEqual([])
  })
})
