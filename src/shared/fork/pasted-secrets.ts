// BAD-1966: keys of a known shape in text pasted into a chat's composer, so the composer can offer to
// keep them out of the message. Shapes only: a match is a likely key, not a checked one. No lookbehind
// (BAD-1950: the phone's web view on iOS 15.1 has none).

export type PastedSecretKind =
  | 'anthropic'
  | 'openai'
  | 'github'
  | 'gitlab'
  | 'aws-access-key-id'
  | 'slack'
  | 'google-api'
  | 'stripe'
  | 'linear'
  | 'npm'
  | 'hugging-face'
  | 'private-key'

export type PastedSecretMatch = {
  kind: PastedSecretKind
  /** The environment name an agent most often reads this key from. */
  envName: string
  start: number
  end: number
}

type Shape = { kind: PastedSecretKind; envName: string; body: string }

// Order matters where shapes share a prefix: the Anthropic `sk-ant-` shape before OpenAI's `sk-`.
const SHAPES: readonly Shape[] = [
  {
    kind: 'anthropic',
    envName: 'ANTHROPIC_API_KEY',
    body: 'sk-ant-[a-z]{2,8}[0-9]{2}-[A-Za-z0-9_-]{40,}'
  },
  {
    kind: 'openai',
    envName: 'OPENAI_API_KEY',
    body: 'sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}'
  },
  {
    kind: 'github',
    envName: 'GITHUB_TOKEN',
    body: '(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})'
  },
  { kind: 'gitlab', envName: 'GITLAB_TOKEN', body: 'glpat-[A-Za-z0-9_-]{20,}' },
  { kind: 'aws-access-key-id', envName: 'AWS_ACCESS_KEY_ID', body: '(?:AKIA|ASIA)[A-Z0-9]{16}' },
  { kind: 'slack', envName: 'SLACK_TOKEN', body: 'xox[abposre]-[A-Za-z0-9-]{20,}' },
  { kind: 'google-api', envName: 'GOOGLE_API_KEY', body: 'AIza[0-9A-Za-z_-]{35}' },
  { kind: 'stripe', envName: 'STRIPE_API_KEY', body: '(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,}' },
  { kind: 'linear', envName: 'LINEAR_API_KEY', body: 'lin_api_[A-Za-z0-9]{40}' },
  { kind: 'npm', envName: 'NPM_TOKEN', body: 'npm_[A-Za-z0-9]{36}' },
  { kind: 'hugging-face', envName: 'HF_TOKEN', body: 'hf_[A-Za-z0-9]{34,}' },
  {
    kind: 'private-key',
    envName: 'PRIVATE_KEY',
    body: '-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\\s\\S]+?-----END (?:[A-Z]+ )*PRIVATE KEY-----'
  }
]

// A key stands alone: nothing of a token's own alphabet right before or after it.
const EDGE = '[A-Za-z0-9_-]'
const SHAPE_PATTERN = new RegExp(
  `(^|[^A-Za-z0-9_-])(${SHAPES.map((shape) => `(${shape.body})`).join('|')})(?!${EDGE})`,
  'g'
)

// Past this a paste is a file or a log, not a key typed by hand; it is not scanned.
const MAX_SCANNED = 256 * 1024

/** Every key-shaped run in `text`, in order and not overlapping. */
export function findPastedSecrets(text: string): PastedSecretMatch[] {
  if (text.length > MAX_SCANNED) {
    return []
  }
  const found: PastedSecretMatch[] = []
  SHAPE_PATTERN.lastIndex = 0
  for (const match of text.matchAll(SHAPE_PATTERN)) {
    const lead = match[1] ?? ''
    const index = SHAPES.findIndex((_, i) => match[i + 3] !== undefined)
    const shape = SHAPES[index]
    if (!shape || match.index === undefined) {
      continue
    }
    const start = match.index + lead.length
    found.push({
      kind: shape.kind,
      envName: shape.envName,
      start,
      end: start + match[2]!.length
    })
  }
  return found
}
