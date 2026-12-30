// BAD-2236 (FORK.md "Turn checkpoints"): what a file holds after the agent's own edits, so that a rewind
// can tell whether something else was written or moved there since.
import { lstat, readFile } from 'node:fs/promises'
import type {
  NativeChatEditFile,
  NativeChatEditLine
} from '#shared/native-chat/tools/native-chat-edit-model'

/** The text after an edit of `before`, null for a new file; null when it cannot be known. */
export type ForkAgentTextEdit = (before: string | null) => string | null

const plain = (text: string) => text.replaceAll('\r\n', '\n')
const linesOf = (text: string) => plain(text).replace(/\n$/, '').split('\n')

const isSameText = (a: string, b: string) => linesOf(a).join('\n') === linesOf(b).join('\n')

/** A whole new text. Over an older one it shows nothing of what was there, so the edit's own patch
 *  must lead from the text known to the new one. */
export function agentRewrote(text: string, patched?: ForkAgentTextEdit): ForkAgentTextEdit {
  return (before) => {
    if (before === null) {
      return text
    }
    const led = patched ? patched(before) : before
    return led !== null && isSameText(led, text) ? text : null
  }
}

/** The snippets an edit tool swapped, as its input names them. */
export function agentSwapped(
  swaps: readonly { from: string; to: string; all: boolean }[]
): ForkAgentTextEdit {
  return (before) => {
    let text = before === null ? null : plain(before)
    for (const { from, to, all } of swaps) {
      const at = text === null || from === '' ? -1 : text.indexOf(plain(from))
      if (text === null || at === -1) {
        return null
      }
      text = all
        ? text.replaceAll(plain(from), () => plain(to))
        : text.slice(0, at) + plain(to) + text.slice(at + plain(from).length)
    }
    return text
  }
}

function regionsOf(lines: readonly NativeChatEditLine[]): NativeChatEditLine[][] {
  const regions: NativeChatEditLine[][] = [[]]
  for (const line of lines) {
    if (line.kind === 'gap') {
      regions.push([])
    } else {
      regions.at(-1)!.push(line)
    }
  }
  return regions.filter((region) => region.length > 0)
}

const rowText = (line: NativeChatEditLine) => line.text.replace(/\r$/, '')

/** Always with a last newline, or a blank last row would be taken for one. */
const textOf = (rows: readonly string[]) => rows.map((row) => `${row}\n`).join('')

/** The rows of a patch, put on the text before it. */
export function agentPatched(file: NativeChatEditFile): ForkAgentTextEdit {
  if (file.truncated) {
    return () => null
  }
  if (file.changeKind === 'added') {
    return agentRewrote(textOf(file.lines.map(rowText)))
  }
  return (before) => {
    if (before === null) {
      return null
    }
    const text = linesOf(before)
    let next = 0
    let shift = 0
    for (const region of regionsOf(file.lines)) {
      const old = region.filter((line) => line.kind !== 'add').map(rowText)
      const now = region.filter((line) => line.kind !== 'del').map(rowText)
      const numbered = region.find((line) => line.oldLineNumber !== null)?.oldLineNumber
      const fits = (at: number) => old.every((line, index) => text[at + index] === line)
      let at = numbered ? numbered - 1 + shift : next
      while (!numbered && at < text.length && !fits(at)) {
        at += 1
      }
      if (old.length === 0 ? before !== '' : !fits(at)) {
        return null
      }
      // An empty file still splits into one row.
      text.splice(at, before === '' ? 1 : old.length, ...now)
      next = at + now.length
      shift += now.length - old.length
    }
    return textOf(text)
  }
}

/** Whether the file still is what the agent wrote; line ends and a last newline aside. */
export async function holdsAgentText(hostPath: string, text: string): Promise<boolean> {
  const stats = await lstat(hostPath)
  // Twice: each line end may take two bytes on disk.
  if (!stats.isFile() || stats.size > Buffer.byteLength(text) * 2 + 2) {
    return false
  }
  return isSameText(await readFile(hostPath, 'utf8'), text)
}
