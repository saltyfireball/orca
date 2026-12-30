// Keys in a file about to be published as an artifact (FORK.md, BAD-2194): which lines hold one and
// what kind it looks like, never the value. The patterns are the chat export's. The export may take
// out too much; a wrong find here stops an agent, so a name's value must also look like a real one.
import { SECRET_ASSIGNMENT_PATTERNS, SECRET_SHAPES } from './session-export/session-export-redact'

/** `line` is 1-based. */
export type ArtifactSecret = { line: number; kind: string }

const NAMED_KIND = 'password or token'

// Embedded files and minified data: no setting is that long, and scanning them is slow.
const LONG_RUN = /[A-Za-z0-9+/=_.-]{4096,}/g

const PLACEHOLDER =
  /^[$%[{(]|\$\{|\{\{|\w\(|[<>\u2026]|\.\.\.|x{4,}|example|placeholder|changeme|redacted|dummy|sample|your[-_]/i
// A link, a path, a style color or a name in code, not a value.
const REFERENCE =
  /^(?:[a-z][a-z0-9+.-]*:\/\/|[./#~]|(?:process|import|env|this|self|config|settings|req)\.)/i

const SECRET_WORDS = new Set(['token', 'secret', 'password', 'passwd', 'credential', 'credentials'])
// `key` alone is a list key, a map key, a keyboard key: these say what it opens.
const KEY_OWNERS = new Set([
  'api',
  'access',
  'account',
  'admin',
  'auth',
  'client',
  'deploy',
  'encryption',
  'license',
  'master',
  'private',
  'secret',
  'service',
  'signing',
  'webhook'
])

// What may follow the word in a name: DB_PASSWORD_PROD, SECRET_KEY_BASE. Not tokenUrl or token_expiry.
const NAME_ENDINGS = new Set([
  'base',
  'dev',
  'live',
  'new',
  'old',
  'prod',
  'staging',
  'test',
  'value'
])

const PRIVATE_KEY_BODY = /-----(?:\\n|\s)*(?:Proc-Type|[A-Za-z0-9+/=]{16})/

const STYLE_NAME = /^sk(?:-[a-z]+|-\d{1,3})+$/

const hasLetterAndDigit = (value: string): boolean => /[A-Za-z]/.test(value) && /\d/.test(value)

/** Whether a setting's name says its value is a secret: API_KEY and dbPassword, not sortKey. */
function namesSecret(lead: string): boolean {
  const name = lead.match(/[A-Za-z0-9_.-]+/)?.[0] ?? ''
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[\s_.-]+/)
    .filter(Boolean)
  while (words.length > 1 && (NAME_ENDINGS.has(words.at(-1)!) || /^\d+$/.test(words.at(-1)!))) {
    words.pop()
  }
  const word = words.at(-1) ?? ''
  return (
    SECRET_WORDS.has(word) ||
    /^(?:api|access|private|secret)key$/.test(word) ||
    (word === 'key' && KEY_OWNERS.has(words.at(-2) ?? ''))
  )
}

function looksReal(value: string): boolean {
  return (
    value.length >= 8 &&
    hasLetterAndDigit(value) &&
    !/\s/.test(value) &&
    !PLACEHOLDER.test(value) &&
    !REFERENCE.test(value)
  )
}

const blank = (run: string): string => ' '.repeat(run.length)

/** The text with markup around a value blanked, at the same offsets. */
function settingsText(text: string): string {
  return text
    .replace(LONG_RUN, blank)
    .replace(/&(?:quot|#34|#39|apos);/g, (entity) => `"${' '.repeat(entity.length - 1)}`)
    .replace(/[*`]+/g, blank)
}

function isSettingSecret(text: string, match: RegExpMatchArray): boolean {
  const lead = match[1] ?? ''
  const at = match.index ?? 0
  // A value on a later line belongs to something else; `--token-gap` is a style variable.
  if (lead.includes('\n') || text[at - 1] === '-') {
    return false
  }
  const value = match[0]
    .slice(lead.length)
    .trim()
    .replace(/^["']\s*|["']$/g, '')
    .split(/(?!^)[<>]/)[0]!
    .trim()
  if (!looksReal(value)) {
    return false
  }
  // "Basic" is also a word: what follows it as a sign-in is base64.
  if (/^basic\b/i.test(lead) && !(/[a-z]/.test(value) && /[A-Z]/.test(value))) {
    return false
  }
  return (
    /^(?:bearer|basic|authorization)\b/i.test(lead) || lead.includes('://') || namesSecret(lead)
  )
}

/** Every line that looks like it holds a key, in order, once for each kind. */
export function findArtifactSecrets(text: string): ArtifactSecret[] {
  const found: { at: number; kind: string }[] = []
  for (const { kind, pattern } of SECRET_SHAPES) {
    for (const match of text.matchAll(pattern)) {
      const key = match[0]
      const real =
        kind === 'private key'
          ? PRIVATE_KEY_BODY.test(key.slice(0, 200))
          : !PLACEHOLDER.test(key) &&
            // `sk-` also starts style names, such as sk-loading-spinner.
            !STYLE_NAME.test(key)
      if (real) {
        found.push({ at: match.index, kind })
      }
    }
  }
  const settings = settingsText(text)
  for (const pattern of SECRET_ASSIGNMENT_PATTERNS) {
    for (const match of settings.matchAll(pattern)) {
      if (isSettingSecret(settings, match)) {
        found.push({ at: match.index + (match[1]?.length ?? 0), kind: NAMED_KIND })
      }
    }
  }
  return linesOf(text, found)
}

function linesOf(text: string, found: { at: number; kind: string }[]): ArtifactSecret[] {
  const kinds = new Map<number, Set<string>>()
  let line = 1
  let read = 0
  for (const { at, kind } of found.sort((a, b) => a.at - b.at)) {
    for (; read < at; read += 1) {
      if (text.charCodeAt(read) === 10) {
        line += 1
      }
    }
    kinds.set(line, (kinds.get(line) ?? new Set()).add(kind))
  }
  return [...kinds].flatMap(([at, names]) => {
    // A named setting whose value also has a known shape is one key: the shape says more.
    const shapes = [...names].filter((name) => name !== NAMED_KIND)
    return (shapes.length > 0 ? shapes : [NAMED_KIND]).map((kind) => ({ line: at, kind }))
  })
}

const LISTED = 10

/** "line 4 (GitHub token), line 9 (password or token) and 3 more". */
export function artifactSecretLines(secrets: readonly ArtifactSecret[]): string {
  const listed = secrets.slice(0, LISTED).map(({ line, kind }) => `line ${line} (${kind})`)
  const more = secrets.length - listed.length
  return `${listed.join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}
