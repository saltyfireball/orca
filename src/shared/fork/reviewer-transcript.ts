// Reviewer gate (BAD-1529, BAD-1548, FORK.md): reading a reviewer run's output. A Codex reviewer
// prints a transcript (its messages, each command and what the command printed); a Claude reviewer
// in print mode prints only its final message.

/** Codex's transcript: the output of a command that succeeded, which is what the reviewer read. */
const READ_OUTPUT_START = /^\s*succeeded in [^:\n]*:\s*$/u
/** Codex's transcript: any other command's output, which is the tool's own result. */
const RUN_OUTPUT_START = /^\s*(?:exited -?\d+|failed|declined|timed out)\b[^:\n]*:\s*$/u
const SECTION_HEADER = /^(?:codex|exec|thinking|user|tokens used|hook: .*|tool .*|mcp: .*)$/u
/** Codex's transcript: the header of a message the model wrote. */
const MESSAGE_HEADER = 'codex'

/** The reviewing tool (ReviewAgent in reviewer-gate.ts, kept here to avoid an import cycle). */
export type ReviewerKind = 'claude' | 'codex'

function outputLines(output: string): string[] {
  return output.replace(/\r\n?/gu, '\n').split('\n')
}

/** The lines outside the output of the commands the reviewer ran; `failed` also skips failed ones. */
export function linesOutsideCommands(output: string, failed: boolean): string[] {
  const own: string[] = []
  let reading = false
  for (const line of outputLines(output)) {
    if (READ_OUTPUT_START.test(line) || (failed && RUN_OUTPUT_START.test(line))) {
      reading = true
      continue
    }
    if (reading && !SECTION_HEADER.test(line) && !RUN_OUTPUT_START.test(line)) {
      continue
    }
    reading = false
    own.push(line)
  }
  return own
}

/**
 * BAD-1529 (round 2): the reviewer run's lines without what a command that succeeded printed. That
 * is text the reviewer read (a file, a diff, a search), so the failure text in a test it read is
 * not its own sandbox failing, nor its own words. A command that failed keeps its output: a sandbox
 * that cannot start fails every command.
 */
export function reviewerOwnLines(output: string): string[] {
  return linesOutsideCommands(output, false)
}

/** Codex's transcript: the sections that hold what the model itself wrote. */
const MODEL_SECTIONS = new Set([MESSAGE_HEADER, 'thinking'])

/**
 * BAD-1576: the reviewer's own words, never a command's output (failed or not) or a command line.
 * Claude in print mode prints only its message. A Codex transcript gives its `codex` and `thinking`
 * sections and the final message; Codex output that is no transcript is read outside any command.
 */
export function reviewerMessageLines(output: string, reviewer: ReviewerKind): string[] {
  const lines = outputLines(output)
  if (reviewer === 'claude') {
    return lines
  }
  if (!lines.some((line) => line === MESSAGE_HEADER || line === 'exec')) {
    return linesOutsideCommands(output, true)
  }
  const own: string[] = []
  let section = ''
  for (const line of linesOutsideCommands(output, true)) {
    if (SECTION_HEADER.test(line)) {
      section = line
    } else if (MODEL_SECTIONS.has(section)) {
      own.push(line)
    }
  }
  return [...own, ...reviewerFinalMessage(output, reviewer)]
}

/** Codex's last lines on stderr: `tokens used` and the count, after which exec prints the answer. */
const TOKENS_USED = 'tokens used'
const TOKEN_COUNT = /^\s*[\d,]+\s*$/u

/**
 * BAD-1548: the reviewer's final message. `codex exec` ends its transcript with `tokens used` and
 * the count, then prints the final message again on stdout, so the message is what follows the
 * last such pair: a pair or a `codex` header planted in a file the reviewer printed comes earlier.
 * A Codex transcript without the pair (it gave no answer) has none; Codex output that is no
 * transcript at all is read outside any command's output. Claude in print mode prints only its
 * final message, so all of it is (a `codex` or `exec` line in its prose is not a header).
 */
export function reviewerFinalMessage(output: string, reviewer: ReviewerKind): string[] {
  const lines = outputLines(output)
  if (reviewer === 'claude') {
    return lines
  }
  for (let index = lines.length - 2; index >= 0; index -= 1) {
    if (lines[index] === TOKENS_USED && TOKEN_COUNT.test(lines[index + 1] ?? '')) {
      return lines.slice(index + 2)
    }
  }
  if (lines.some((line) => line === MESSAGE_HEADER || line === 'exec')) {
    return []
  }
  return linesOutsideCommands(output, true)
}

export type ReviewVerdict =
  | { kind: 'clean' }
  | { kind: 'findings'; count: number }
  | { kind: 'unreadable' }

export const VERDICT_LINE = /^\s*VERDICT:\s*(CLEAN|FINDINGS)\b(?:\s+(\d{1,4}))?\s*$/u
const PROOF_LINE = /^\s*REVIEWED:\s*([0-9a-f]{7,64})\s+FILES\s+(\d{1,6})\s*$/u

/** The last two non-blank lines of the final message: the proof line (if any) and the verdict line. */
function closingLines(output: string, reviewer: ReviewerKind): [string, string] {
  const lines = reviewerFinalMessage(output, reviewer).filter((line) => line.trim() !== '')
  return [lines.at(-2) ?? '', lines.at(-1) ?? '']
}

/**
 * The VERDICT line that closes the reviewer's own final message (BAD-1548). A VERDICT line in what
 * a command printed (a file or a diff the worker wrote), or one the reviewer quoted before more
 * text, is not its verdict. A prompt echoed by the tool is one long line, so it never matches.
 */
export function parseReviewVerdict(output: string, reviewer: ReviewerKind): ReviewVerdict {
  const match = VERDICT_LINE.exec(closingLines(output, reviewer)[1])
  if (!match) {
    return { kind: 'unreadable' }
  }
  if (match[1] === 'CLEAN') {
    return { kind: 'clean' }
  }
  const count = match[2] ? Number.parseInt(match[2], 10) : 1
  return { kind: 'findings', count: Math.max(1, count) }
}

/** What the reviewer says it read: the commit and the changed-file count (BAD-1548). */
export type ReviewProof = { sha: string; files: number }

/** The REVIEWED line right before the closing VERDICT line, or null. */
export function parseReviewProof(output: string, reviewer: ReviewerKind): ReviewProof | null {
  const [proof, verdict] = closingLines(output, reviewer)
  const match = VERDICT_LINE.test(verdict) ? PROOF_LINE.exec(proof) : null
  return match?.[1] && match[2] ? { sha: match[1], files: Number.parseInt(match[2], 10) } : null
}
