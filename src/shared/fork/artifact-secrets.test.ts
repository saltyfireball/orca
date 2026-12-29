// BAD-2194: which lines of a page about to be published hold a key. All values are made up.
import { expect, it } from 'vitest'
import { artifactSecretLines, findArtifactSecrets } from './artifact-secrets'

const GITHUB = `ghp_${'a1B2c3D4e5'.repeat(4)}`

it.each([
  ['Deploy log', `token used: ${GITHUB}`, 'GitHub token'],
  ['Env', 'export SERVICE_API_KEY=q8Zr71mWc04T', 'password or token'],
  ['Quoted', '{"dbPassword": "tulip-4471-moss"}', 'password or token'],
  ['Markdown', '- **Access token:** `q8Zr71mWc04T`', 'password or token'],
  ['Html', '<td>API_TOKEN=q8Zr71mWc04T</td>', 'password or token'],
  [
    'Escaped html',
    '<pre>&quot;client_secret&quot;: &quot;q8Zr71mWc04T&quot;</pre>',
    'password or token'
  ],
  ['Header', 'curl -H "Authorization: Bearer q8Zr71mWc04T"', 'password or token'],
  ['Url', 'postgres://app:tulip4471@db.internal/app', 'password or token'],
  [
    'Pem',
    '-----BEGIN PRIVATE KEY-----\nMIIBVgIBADANBgkqhkiG9w0B\n-----END PRIVATE KEY-----',
    'private key'
  ]
])('finds the line of a key: %s', (_name, line, kind) => {
  expect(findArtifactSecrets(`# Report\n\n${line}\nend`)).toEqual([{ line: 3, kind }])
})

it.each([
  'API_KEY=<your key>',
  'API_KEY=${SERVICE_API_KEY_2}',
  'const token = process.env.TOKEN_2',
  'const token = readToken(file1)',
  'GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  '{"token": "[redacted]"}',
  "rows.map((row) => ({ key: 'row-12345678', sortKey: 'created2026' }))",
  '--accent-token: #3b82f6aa; color: var(--accent-token-500)',
  '<div class="sk-loading-spinner-container-2 basic layout2column">',
  'max_tokens: 128000, tokenUrl: "https://login.internal/oauth2/token"',
  'Password: at least 12 characters',
  'Basic understanding2026 of keyboard: layout12345',
  'A PEM file starts with -----BEGIN PRIVATE KEY----- and is text.',
  '## Access token:\n\nversion2026-notes'
])('leaves alone: %s', (text) => {
  expect(findArtifactSecrets(text)).toEqual([])
})

it('reads a page of the largest size in a moment', () => {
  const page = `${'<p>key-a.b-'.repeat(200_000)}${'A1b2/key'.repeat(400_000)}\n${GITHUB}`
  const started = performance.now()
  expect(findArtifactSecrets(page)).toEqual([{ line: 2, kind: 'GitHub token' }])
  expect(performance.now() - started).toBeLessThan(5000)
})

it('names lines and kinds, and counts the rest', () => {
  const text = Array.from({ length: 12 }, () => GITHUB).join('\n')
  const words = artifactSecretLines(findArtifactSecrets(text))
  expect(words).toMatch(/^line 1 \(GitHub token\), line 2 .* and 2 more$/)
  expect(words).not.toContain(GITHUB)
})
