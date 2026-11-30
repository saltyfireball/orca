// BAD-1230: reads one OSC 7577 report body as the Program Resume Protocol (rev 0.5) says: the mac
// and the time first (a report failing either is ignored and changes nothing), then a strict parse
// (a report failing it is rejected, which removes its owner's record).
import { createHash, timingSafeEqual } from 'node:crypto'

/** The token a pane's first process gets in OSC7577_TOKEN. */
export const OSC7577_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22,64}$/
export const OSC7577_TIME_WINDOW_SECONDS = 60
export const OSC7577_MAX_ARGV = 64

const KNOWN_KEYS = new Set(['pid', 'time', 'argv', 'cwd', 'clear', 'need'])
const PAIR = /^([a-z]+)=([A-Za-z0-9_.,+/=-]*)$/
const DECIMAL = /^[1-9][0-9]*$/
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
const CONTROL = /\p{Cc}/u
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/

export type Osc7577Outcome =
  | { kind: 'ignored'; reason: string }
  | { kind: 'rejected'; pid: number | null; reason: string }
  | { kind: 'record'; pid: number; time: number; argv: string[]; cwd: string | null }
  | { kind: 'clear'; pid: number; time: number }

function decimal(value: string | undefined): number | null {
  if (value === undefined || !DECIMAL.test(value)) {
    return null
  }
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : null
}

/** Standard base64 of UTF-8 text with no control character; padding optional but exact. */
export function decodeOsc7577Text(value: string): string | null {
  if (!BASE64.test(value)) {
    return null
  }
  const padded = value.includes('=')
  if (padded ? value.length % 4 !== 0 : value.length % 4 === 1) {
    return null
  }
  const bytes = Buffer.from(value, 'base64')
  if (bytes.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) {
    return null
  }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
  return CONTROL.test(text) ? null : text
}

export function isOsc7577AbsolutePath(path: string): boolean {
  return path.startsWith('/') || path.startsWith('\\\\') || WINDOWS_DRIVE.test(path)
}

function isArgv0(arg: string): boolean {
  if (arg.length === 0) {
    return false
  }
  return isOsc7577AbsolutePath(arg) || (!/[/\\]/.test(arg) && !arg.startsWith('-'))
}

function macMatches(signed: string, mac: string, token: string): boolean {
  const expected = createHash('sha256').update(`${signed}:${token}`, 'utf8').digest('hex')
  return timingSafeEqual(Buffer.from(expected, 'ascii'), Buffer.from(mac, 'ascii'))
}

function lenientValue(pairs: readonly string[], key: string): string | undefined {
  const pair = pairs.find((entry) => entry.startsWith(`${key}=`))
  return pair?.slice(key.length + 1)
}

function readArgv(value: string): string[] | string {
  const parts = value.split(',')
  if (parts.length > OSC7577_MAX_ARGV) {
    return 'argv-too-long'
  }
  const argv: string[] = []
  for (const part of parts) {
    const text = decodeOsc7577Text(part)
    if (text === null) {
      return 'argv-encoding'
    }
    argv.push(text)
  }
  return isArgv0(argv[0]) ? argv : 'argv0'
}

/** `nowSeconds` is the terminal's clock when the report arrived. */
export function readOsc7577Report(body: string, token: string, nowSeconds: number): Osc7577Outcome {
  const match = /^([\s\S]*):mac=([0-9a-f]{64})$/.exec(body)
  if (!match) {
    return { kind: 'ignored', reason: 'no-final-mac' }
  }
  const [, signed, mac] = match
  if (!OSC7577_TOKEN_PATTERN.test(token) || !macMatches(signed, mac, token)) {
    return { kind: 'ignored', reason: 'mac' }
  }
  const pairs = signed.split(':')
  const time = decimal(lenientValue(pairs, 'time'))
  if (time === null || Math.abs(nowSeconds - time) > OSC7577_TIME_WINDOW_SECONDS) {
    return { kind: 'ignored', reason: 'time' }
  }
  const pid = decimal(lenientValue(pairs, 'pid'))
  const reject = (reason: string): Osc7577Outcome => ({ kind: 'rejected', pid, reason })
  const values = new Map<string, string>()
  for (const pair of pairs) {
    const parsed = PAIR.exec(pair)
    if (!parsed) {
      return reject('malformed-pair')
    }
    if (values.has(parsed[1])) {
      return reject('repeated-key')
    }
    values.set(parsed[1], parsed[2])
  }
  if (pid === null || values.get('time') !== String(time)) {
    return reject('pid')
  }
  const need = values.get('need')
  if (need !== undefined && need.split(',').some((key) => !KNOWN_KEYS.has(key))) {
    return reject('need')
  }
  const argvValue = values.get('argv')
  const clear = values.get('clear')
  if ((argvValue === undefined) === (clear === undefined)) {
    return reject('argv-or-clear')
  }
  if (clear !== undefined) {
    return clear === '1' ? { kind: 'clear', pid, time } : reject('clear')
  }
  const argv = readArgv(argvValue!)
  if (typeof argv === 'string') {
    return reject(argv)
  }
  const cwdValue = values.get('cwd')
  let cwd: string | null = null
  if (cwdValue !== undefined) {
    cwd = decodeOsc7577Text(cwdValue)
    if (cwd === null || !isOsc7577AbsolutePath(cwd)) {
      return reject('cwd')
    }
  }
  return { kind: 'record', pid, time, argv, cwd }
}
