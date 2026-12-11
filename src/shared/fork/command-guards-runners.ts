// Command guards (FORK.md, BAD-1578): the command runners whose operands are more than the command
// (taskset's mask, chrt's priority, script's file, parallel's arguments), that run shell text
// (watch, script -c, strace -o '|cmd') or take options of their own shape (macOS arch).

import { CONTAINER_RUNNERS, type ContainerRead } from './command-guards-containers'
import { MORE_RUNNERS } from './command-guards-more-runners'
import { THIRD_RUNNERS } from './command-guards-third-runners'
import { WRAPPER_OPTIONS, readWrapperOptions } from './command-guards-wrapper-options'

type Unread = { scripts: string[]; unread: string | null }
/** `cwdUnknown` (BAD-1622): the command runs in another folder, so its relative paths are unknown.
 *  `container` (BAD-1723): the command runs in a container that sees these host folders. */
export type RunnerRead = ({ words: string[]; stdinArgs: boolean } | Unread) & {
  cwdUnknown?: boolean
  container?: ContainerRead
}

const quote = (word: string): string => `'${word.replace(/'/g, `'\\''`)}'`
const line = (words: readonly string[]): string => words.map(quote).join(' ')

/** taskset [options] MASK command; with -p the operands are a mask and a pid, which run nothing. */
function taskset(words: string[]): RunnerRead {
  const read = readWrapperOptions(words, WRAPPER_OPTIONS.taskset)
  return 'rest' in read ? { words: read.rest.slice(1), stdinArgs: false } : read
}

/** chrt [options] [PRIORITY] command: a priority is taken only when digits and a command follow it. */
function chrt(words: string[]): RunnerRead {
  const read = readWrapperOptions(words, WRAPPER_OPTIONS.chrt)
  if (!('rest' in read)) {
    return read
  }
  const priority = read.rest.length > 1 && /^\d+$/.test(read.rest[0])
  return { words: priority ? read.rest.slice(1) : read.rest, stdinArgs: false }
}

/** strace [options] command; `-o '|cmd'` or `-o '!cmd'` pipes the trace into a shell command. */
function strace(words: string[]): RunnerRead {
  const read = readWrapperOptions(words, WRAPPER_OPTIONS.strace)
  if (!('rest' in read)) {
    return read
  }
  const piped = read.values
    .filter(([key, value]) => (key === 'o' || key === '--output') && /^[|!]/.test(value))
    .map(([, value]) => value.slice(1))
  return piped.length === 0
    ? { words: read.rest, stdinArgs: false }
    : { scripts: [...piped, line(read.rest)], unread: null }
}

/** watch [options] command: the words joined run through `sh -c`, or as words with -x/--exec. */
function watch(words: string[]): RunnerRead {
  const read = readWrapperOptions(words, WRAPPER_OPTIONS.watch)
  if (!('rest' in read)) {
    return read
  }
  return read.flags.includes('x') || read.flags.includes('--exec')
    ? { words: read.rest, stdinArgs: false }
    : { scripts: [read.rest.join(' ')], unread: null }
}

/** script: util-linux runs -c TEXT or the words after `--` (its options may follow the file);
 *  BSD and macOS run the words after the file. Each reading is checked. */
function script(words: string[]): RunnerRead {
  const dash = words.indexOf('--', 1)
  const head = dash === -1 ? words : words.slice(0, dash)
  const read = readWrapperOptions(head, WRAPPER_OPTIONS.script)
  if (!('rest' in read)) {
    return read
  }
  const commands = (values: [string, string][]): string[] =>
    values.filter(([key]) => key === 'c' || key === '--command').map(([, value]) => value)
  const scripts = commands(read.values)
  // util-linux permutes: an option after the file still counts.
  let rest = read.rest.slice(1)
  while (rest.length > 0) {
    const later = readWrapperOptions(['script', ...rest], WRAPPER_OPTIONS.script)
    if (!('rest' in later)) {
      break
    }
    scripts.push(...commands(later.values))
    rest = later.rest.slice(1)
  }
  const bsd = read.rest.slice(1)
  const after = dash === -1 ? [] : words.slice(dash + 1)
  scripts.push(...[bsd, after].filter((part) => part.length > 0).map(line))
  return { scripts, unread: null }
}

const PARALLEL_INPUTS = new Set([':::', '::::', ':::+', '::::+'])
const SHELL_TEXT = /[\s;&|<>`$()]/

/** GNU parallel [options] command ::: args: the command with its arguments appended; with no
 *  `:::` the arguments come from standard input (as xargs), and with no command each argument is a
 *  command line. */
function parallel(words: string[]): RunnerRead {
  const read = readWrapperOptions(words, WRAPPER_OPTIONS.parallel)
  if (!('rest' in read)) {
    return read
  }
  const split = read.rest.findIndex((word) => PARALLEL_INPUTS.has(word))
  const command = split === -1 ? read.rest : read.rest.slice(0, split)
  const args = split === -1 ? [] : read.rest.slice(split).filter((w) => !PARALLEL_INPUTS.has(w))
  const fromFiles = read.rest.some((word) => word.startsWith('::::'))
  const fromInput =
    split === -1 || fromFiles || read.values.some(([key]) => key === 'a' || key === '--arg-file')
  if (command.length === 0) {
    return fromInput
      ? {
          scripts: [],
          unread: 'parallel runs the command lines its input gives'
        }
      : { scripts: args, unread: null }
  }
  if (command.some((word) => SHELL_TEXT.test(word))) {
    return {
      scripts: [[command.join(' '), line(args)].join(' ').trim()],
      unread: null
    }
  }
  return { words: [...command, ...args], stdinArgs: fromInput }
}

const ARCH_FLAG = /^-(32|64|c|h|i386|x86_64h?|arm64e?|arm64_32|ppc(64)?)$/

/** macOS arch [-32|-64|-ARCH|-arch ARCH]... [-c] [-d NAME]... [-e NAME=VALUE]... command. */
function arch(words: string[]): RunnerRead {
  let i = 1
  while (i < words.length && words[i].startsWith('-')) {
    const word = words[i]
    if (word === '--') {
      i += 1
      break
    }
    if (word === '-arch' || word === '-d' || word === '-e') {
      i += 2
    } else if (ARCH_FLAG.test(word)) {
      i += 1
    } else {
      return {
        scripts: [],
        unread: `arch takes an option the guard does not know (${word.slice(0, 40)})`
      }
    }
  }
  return { words: words.slice(i), stdinArgs: false }
}

/** Runners read by their own code here; the other runners need only their option table. */
export const RUNNERS: Record<string, (words: string[]) => RunnerRead> = {
  taskset,
  chrt,
  strace,
  watch,
  script,
  parallel,
  arch,
  ...MORE_RUNNERS,
  ...THIRD_RUNNERS,
  ...CONTAINER_RUNNERS
}
