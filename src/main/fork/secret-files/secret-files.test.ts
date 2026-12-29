// BAD-2204: a secret file staged by mistake is named in a generated text's prompt, never sent. Real
// git, the real context readers and a real run of a custom agent that writes down what it is given.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildForkReviewGuidePrompt,
  normalizeForkReviewGuideAnswer
} from '../../../shared/fork/review-guide-writer'
import {
  forkFirstLookAtSecretFiles,
  forkWithholdSecretFiles,
  isForkSecretFile
} from '../../../shared/fork/secret-files'
import { getStagedCommitContext } from '../../git/source-control/mutations/staged-commit-context'
import {
  generateCommitMessageFromContext,
  generatePullRequestFieldsFromContext
} from '../../text-generation/commit-message-text-generation'
import { getPullRequestDraftContext } from '../../text-generation/pull-request-context/pull-request-context'

const MARKER = 'MARKER-7f3a'

describe('the list of names', () => {
  it.each([
    '.env',
    '.env.local',
    '.env.production',
    '.envrc',
    'deploy/prod.env',
    'certs/server.pem',
    'server.KEY',
    'app.p12',
    'id_rsa',
    'id_ed25519',
    'id_ed25519.bak',
    'id_work',
    '.aws/credentials',
    'credentials.json',
    'aws-credentials.yml',
    '.git-credentials',
    'secrets.yaml',
    'client_secret_1.json',
    'service-account.json',
    '.netrc',
    'config\\.env'
  ])('holds %s back', (path) => {
    expect(isForkSecretFile(path)).toBe(true)
  })

  it.each([
    '.env.example',
    '.env.sample',
    '.env.local.template',
    '.env.dist',
    'example.env',
    'credentials.json.example',
    'id_rsa.pub',
    'id_generator.ts',
    'src/credentials.ts',
    'src/environment.ts',
    'src/secrets.ts',
    'docs/keys.md',
    'src/keyboard.key.ts',
    'package.json'
  ])('sends %s', (path) => {
    expect(isForkSecretFile(path)).toBe(false)
  })
})

describe('generated texts', () => {
  let root = ''
  let repo = ''
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  const sentToTheAgent = (): string => readFileSync(join(root, 'prompt.txt'), 'utf8')
  const params = (template?: string) => ({
    agentId: 'custom' as const,
    model: '',
    customAgentCommand: `tee ${join(root, 'prompt.txt')}`,
    ...(template ? { commandInputTemplate: template } : {})
  })

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'fork-secret-files-'))
    repo = join(root, 'repo')
    mkdirSync(repo)
    git('init', '-q', '-b', 'main')
    git('config', 'user.email', 'dev@example.com')
    git('config', 'user.name', 'Dev')
    git('config', 'commit.gpgsign', 'false')
    write('app.ts', 'export const a = 1\n')
    write('old.env', `OLD=${MARKER}-old\n${'x=1\n'.repeat(20)}`)
    git('add', '-A')
    git('commit', '-qm', 'base')
    git('switch', '-qc', 'feature')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const change = (): void => {
    write('.env', `TOKEN=${MARKER}\n`)
    write('conf dir/.env.local', `TOKEN=${MARKER}\ndiff --git a/x b/x\n`)
    write('cl\u00E9s/server.pem', `${MARKER}\n`)
    write('.env.example', 'TOKEN=put-yours-here\n')
    write('app.ts', 'export const a = 2\n')
    // A secret file under a new, plain name: the hunk still shows its lines.
    git('mv', 'old.env', 'notes.txt')
    write('notes.txt', `OLD=${MARKER}-new\n${'x=1\n'.repeat(20)}`)
    git('add', '-A')
  }
  const expectHeldBack = (prompt: string): void => {
    expect(prompt).not.toContain(MARKER)
    expect(prompt).toContain('.env.local')
    expect(prompt).toContain('put-yours-here')
    expect(prompt).toContain('+export const a = 2')
    expect(prompt).toContain('may hold secrets')
  }
  const FILES = ['.env', 'conf dir/.env.local', 'old.env', 'cl\u00E9s/server.pem']

  it.each([
    ['the built-in prompt', undefined],
    ['a prompt of the person that uses {stagedPatch}', '{stagedFiles} {stagedPatch}']
  ])('a commit message: %s', async (_what, template) => {
    change()
    const context = await getStagedCommitContext(repo)
    const result = await generateCommitMessageFromContext(context!, params(template), {
      kind: 'local',
      cwd: repo
    })
    expectHeldBack(sentToTheAgent())
    expect(result).toMatchObject({ success: true })
    expect(result.success && result.withheldSecretFiles?.toSorted()).toEqual(FILES.toSorted())
  })

  it('a commit message, under git settings that write other headers', async () => {
    for (const [key, value] of [
      ['diff.noprefix', 'true'],
      ['diff.mnemonicPrefix', 'true']
    ]) {
      git('config', key, value)
      change()
      expect((await getStagedCommitContext(repo))!.stagedPatch).not.toContain(MARKER)
      git('config', '--unset', key)
      git('reset', '-q', '--hard')
    }
  })

  it('a pull request text', async () => {
    change()
    git('commit', '-qm', 'work')
    git('init', '-q', '--bare', join(root, 'remote.git'))
    git('remote', 'add', 'origin', join(root, 'remote.git'))
    git('push', '-q', 'origin', 'main', 'feature')
    git('fetch', '-q', 'origin')
    const context = await getPullRequestDraftContext(
      async (args) => ({ stdout: git(...args), stderr: '' }),
      { base: 'main', currentTitle: '', currentBody: '', currentDraft: false }
    )
    expect(context!.withheldSecretFiles?.toSorted()).toEqual(FILES.toSorted())
    await generatePullRequestFieldsFromContext(context!, params(), { kind: 'local', cwd: repo })
    expectHeldBack(sentToTheAgent())
  })

  it('names nothing when no such file is staged', async () => {
    write('app.ts', 'export const a = 3\n')
    git('add', '-A')
    expect(await getStagedCommitContext(repo)).not.toHaveProperty('withheldSecretFiles')
  })
})

it('a review guide names the file, keeps it out of the prompt and the guide, and says so', () => {
  const file = (path: string, patch: string, oldPath?: string) => ({
    path,
    ...(oldPath ? { oldPath } : {}),
    status: 'added',
    additions: 1,
    deletions: 0,
    patch: `@@ -0,0 +1 @@\n+${patch}`
  })
  const files = [
    file('.env', MARKER),
    file('notes.txt', MARKER, 'server.pem'),
    file('.env.example', 'put-yours-here')
  ]
  const prompt = buildForkReviewGuidePrompt({
    pr: {
      owner: 'o',
      repo: 'r',
      number: 1,
      title: 't',
      body: '',
      author: 'a',
      baseRef: 'main',
      headRef: 'f',
      headSha: 'abcdef1',
      files
    },
    instructions: '',
    maxPatchBytes: 10_000,
    marker: 'm'
  })
  expect(prompt).not.toContain(MARKER)
  expect(prompt).toContain('--- .env\n(contents left out')
  expect(prompt).toContain('put-yours-here')
  const guide = normalizeForkReviewGuideAnswer(
    { summary: 'Adds settings.', stops: [{ title: 'Settings', files: [{ path: '.env' }] }] },
    files
  )
  expect(guide.summary).toBe('Adds settings.\n\nNot read, may hold secrets: .env, notes.txt.')
  expect(JSON.stringify(guide)).not.toContain(MARKER)
})

it('keeps a patch without secret files byte for byte', () => {
  const patch = 'diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-a\n+diff --git a/.env b/.env\n'
  expect(forkWithholdSecretFiles(patch, 'M\ta.ts')).toEqual({ patch })
})

it('stops a one-click flow once per list, and again after the file was taken out', () => {
  const look = (files: string[]) => forkFirstLookAtSecretFiles('workspace', files)
  expect(look(['.env'])).toBe(true)
  expect(look(['.env'])).toBe(false)
  expect(look(['.env', 'a.pem'])).toBe(true)
  expect(look([])).toBe(false)
  expect(look(['.env', 'a.pem'])).toBe(true)
})
