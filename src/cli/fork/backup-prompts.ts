// BAD-2358: the two questions `orca backup restore` asks a person at a terminal.
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'

export type BackupPrompts = {
  /** Typed without showing it; the key never goes in an argument, a history or a log. */
  askKey(question: string): Promise<string>
  /** True only for the word itself. */
  confirm(question: string, word: string): Promise<boolean>
}

/** None for a pipe or a script: a restore is for a person. */
export function terminalBackupPrompts(): BackupPrompts | null {
  return process.stdin.isTTY && process.stderr.isTTY
    ? {
        askKey: (question) => ask(question, true),
        confirm: async (question, word) => (await ask(question, false)).trim() === word
      }
    : null
}

/** An empty answer for Ctrl-C and the end of the input. */
function ask(question: string, hidden: boolean): Promise<string> {
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() })
  const reader = createInterface({
    input: process.stdin,
    output: hidden ? silent : process.stderr,
    terminal: true
  })
  // Only now: the terminal shows what is typed or pasted until the reader above has taken it over.
  process.stderr.write(question)
  return new Promise((resolve) => {
    let answer = ''
    reader.once('line', (line) => {
      answer = line
      reader.close()
    })
    reader.once('SIGINT', () => reader.close())
    reader.once('close', () => {
      if (hidden) {
        process.stderr.write('\n')
      }
      resolve(answer)
    })
  })
}
