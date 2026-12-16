import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const repoRoot = resolve(import.meta.dirname, '../../..')
const script = resolve(import.meta.dirname, 'pull-smoke-images.sh')

const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

// A fake docker that logs each call ("pull <ref> <anon|login>" or "tag <from> <to>") and lets a
// pull through only when its ref, with how it was made, is listed in FAKE_DOCKER_ALLOW.
function run(images, allow, args = []) {
  const dir = mkdtempSync(join(tmpdir(), 'pull-smoke-images-'))
  dirs.push(dir)
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  const log = join(dir, 'docker.log')
  writeFileSync(
    join(bin, 'docker'),
    `#!/bin/bash
how=login
[ -n "\${DOCKER_CONFIG:-}" ] && how=anon
if [ "$1" = pull ]; then
  ref="\${@: -1}"
  echo "pull $ref $how" >>"$FAKE_DOCKER_LOG"
  case " $FAKE_DOCKER_ALLOW " in *" $ref@$how "*) exit 0 ;; esac
  echo "Error response from daemon: unauthorized: incorrect username or password" >&2
  exit 1
fi
if [ "$1" = tag ]; then
  echo "tag $2 $3" >>"$FAKE_DOCKER_LOG"
  exit 0
fi
exit 1
`
  )
  chmodSync(join(bin, 'docker'), 0o755)
  const result = spawnSync('bash', [script, ...args, ...images], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      FAKE_DOCKER_LOG: log,
      FAKE_DOCKER_ALLOW: allow.join(' '),
      PULL_ATTEMPTS: '2',
      PULL_PAUSE_SECONDS: '0',
      PULL_MIRRORS: 'mirror.example/library other.example/library'
    }
  })
  let calls = []
  try {
    calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)
  } catch {
    calls = []
  }
  return { status: result.status, stdout: result.stdout, out: result.stdout + result.stderr, calls }
}

describe('pull-smoke-images.sh', () => {
  it('pulls from Docker Hub with the runner login when that works, once per image', () => {
    const r = run(['ubuntu:24.04', 'almalinux:8'], ['ubuntu:24.04@login', 'almalinux:8@login'])
    expect(r.status).toBe(0)
    expect(r.calls.sort()).toEqual(['pull almalinux:8 login', 'pull ubuntu:24.04 login'])
  })

  it('retries the login pull, then pulls anonymously when the login is refused', () => {
    const r = run(['debian:12-slim'], ['debian:12-slim@anon'])
    expect(r.status).toBe(0)
    expect(r.calls).toEqual([
      'pull debian:12-slim login',
      'pull debian:12-slim login',
      'pull debian:12-slim anon'
    ])
    expect(r.out).toContain('without the runner')
  })

  it('falls back to a mirror and tags it as the Docker Hub name', () => {
    const r = run(['ubuntu:24.04'], ['other.example/library/ubuntu:24.04@anon'])
    expect(r.status).toBe(0)
    expect(r.calls.slice(-3)).toEqual([
      'pull mirror.example/library/ubuntu:24.04 anon',
      'pull other.example/library/ubuntu:24.04 anon',
      'tag other.example/library/ubuntu:24.04 ubuntu:24.04'
    ])
    expect(r.out).toContain('from other.example/library')
  })

  it('fails, naming the image, when no source gives it, even when the others pulled', () => {
    const r = run(['ubuntu:24.04', 'almalinux:8'], ['ubuntu:24.04@login'])
    expect(r.status).toBe(1)
    expect(r.out).toContain('::error::Could not pull almalinux:8')
    expect(r.out).not.toContain('Could not pull ubuntu:24.04')
  })

  it('refuses to run with no image', () => {
    const r = run([], [])
    expect(r.status).toBe(2)
  })

  it('--print prints the Docker Hub reference, and nothing else on stdout, when Docker Hub gives it', () => {
    const ref = 'node:24-alpine@sha256:abc'
    const r = run([ref], [`${ref}@anon`], ['--print'])
    expect(r.status).toBe(0)
    expect(r.stdout).toBe(`${ref}\n`)
    expect(r.out).toContain('without the runner')
  })

  it('--print prints the mirror reference with the same digest, without tagging, when only a mirror gives it', () => {
    const ref = 'node:24-alpine@sha256:abc'
    const r = run([ref], [`mirror.example/library/${ref}@anon`], ['--print'])
    expect(r.status).toBe(0)
    expect(r.stdout).toBe(`mirror.example/library/${ref}\n`)
    expect(r.calls.some((call) => call.startsWith('tag '))).toBe(false)
  })

  it('--print prints nothing and fails when no source gives the image', () => {
    const r = run(['node:24-alpine@sha256:abc'], [], ['--print'])
    expect(r.status).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.out).toContain('::error::Could not pull node:24-alpine@sha256:abc')
  })

  it('--print takes exactly one image', () => {
    expect(run(['a:1', 'b:1'], [], ['--print']).status).toBe(2)
  })
})
