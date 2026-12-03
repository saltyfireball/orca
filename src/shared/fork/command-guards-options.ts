// Command guards (FORK.md, BAD-1391): a getopt-style option scan for the wrappers the shell reader
// looks through (command-guards-wrappers.ts).

export type OptionScan = {
  /** The index of the first operand (words.length when there is none). */
  operand: number
  /** Every short option letter seen. */
  flags: string
  /** Options that took a value: [letter or --long name, value]. */
  values: [string, string][]
}

type ScanMode = {
  /** `+o` style options (shells). */
  plus?: boolean
  /** A value letter always takes the next word, and the cluster goes on (bash `-co pipefail`). */
  shellValues?: boolean
}

/** A getopt-style scan from `from`: short clusters and long options, up to the first operand or `--`. */
export function scanOptions(
  words: readonly string[],
  from: number,
  shortValue: string,
  longValue: ReadonlySet<string>,
  mode: ScanMode = {}
): OptionScan {
  const scan: OptionScan = { operand: words.length, flags: '', values: [] }
  let i = from
  while (i < words.length) {
    const word = words[i]
    if (word === '--' || (mode.plus && word === '-')) {
      scan.operand = i + 1
      return scan
    }
    if (word.startsWith('--')) {
      const eq = word.indexOf('=')
      const name = eq > 0 ? word.slice(0, eq) : word
      const takesNext = eq === -1 && longValue.has(name)
      scan.values.push([name, eq > 0 ? word.slice(eq + 1) : takesNext ? (words[i + 1] ?? '') : ''])
      i += takesNext ? 2 : 1
      continue
    }
    if (word.length < 2 || !(word.startsWith('-') || (mode.plus && word.startsWith('+')))) {
      scan.operand = i
      return scan
    }
    let step = 1
    for (let j = 1; j < word.length; j += 1) {
      const letter = word[j]
      scan.flags += letter
      if (!shortValue.includes(letter)) {
        continue
      }
      if (mode.shellValues) {
        scan.values.push([letter, words[i + step] ?? ''])
        step += 1
        continue
      }
      const rest = word.slice(j + 1)
      scan.values.push([letter, rest || (words[i + 1] ?? '')])
      step = rest ? 1 : 2
      break
    }
    i += step
  }
  return scan
}
