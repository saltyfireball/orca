// BAD-2327: the generated hook and status line scripts, run by the real cmd.exe and curl.exe with the
// native helper missing, against a stand-in server. The post arrives with its tokens, no command line
// shows one, and the config file is the user's own and gone afterwards. On Windows only:
// fork-windows-junction-test.yml runs it and fails when it was skipped.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { writeEndpointFile } from '#shared/agent-hook-listener/transport/endpoint-publication'
import { buildWindowsAgentHookPostCommand } from '../../agent-hooks/installation/commands/windows-agent-hook-post-command'
import { getManagedScript as claudeHook } from '../../claude/hooks/hook-script'
import { getManagedStatusLineScript as statusLine } from '../../claude/hooks/statusline-script'

const HOOK_TOKEN = 'hook-token-3f9c2a'
const LAUNCH_TOKEN = 'launch-token-81be47'
const PAYLOAD = '{"hook_event_name":"Stop","note":"a & b","rate_limits":{"five_hour":1}}'
const PANE = 'tab-1:6d1f0c52-7f0e-4f0b-9a51-3f7a1c2b9e10'
/** Jcode's form: delayed expansion on, the payload read from a file. */
const jcodeForm = (): string =>
  [
    '@echo off',
    'setlocal DisableDelayedExpansion',
    buildWindowsAgentHookPostCommand('jcode', {
      delayedExpansion: true,
      stdinFile: '!SAMPLE_FILE!',
      fallbackBeforeCurl: [
        'set "SAMPLE_FILE=%TEMP%\\sample.json"',
        'setlocal EnableDelayedExpansion',
        '>"!SAMPLE_FILE!" echo(!SAMPLE_PAYLOAD!'
      ],
      fallbackAfterCurl: ['del "!SAMPLE_FILE!" 2>nul']
    }),
    'exit /b 0',
    ''
  ].join('\r\n')
const SCRIPTS = {
  'DIAG old findstr': () =>
    statusLine().replace('<"%ORCA_STATUSLINE_PAYLOAD_FILE%"', '"%ORCA_STATUSLINE_PAYLOAD_FILE%"'),
  'a hook': claudeHook,
  "a hook in Jcode's form": jcodeForm,
  'the status line': statusLine
}
type Script = keyof typeof SCRIPTS
const NAMES = (Object.keys(SCRIPTS) as Script[]).filter((name) => !name.startsWith('DIAG'))
const FOLDERS = [
  'ann',
  'Ann Lee',
  'Tom & Co',
  'Zo\u00eb',
  '\u0416\u0430\u043d\u043d\u0430',
  '100% (a!b)'
]

type Post = { headers: IncomingHttpHeaders; form: URLSearchParams; config: string; access: string }

describe.skipIf(process.platform !== 'win32')('Windows hooks in cmd.exe', () => {
  let root = ''
  let server: Server
  let port = 0
  let hooks = ''
  let answers = true
  /** Off while several hooks run at once, whose folders cannot be told apart. */
  let looks = true
  let posts: Post[] = []
  let watcher: ChildProcess
  let commandLines: string[] = []

  const configFolders = (): string[] =>
    readdirSync(hooks).filter((name) => name.startsWith('curl-'))

  beforeAll(async () => {
    // In the user's own folder, as Orca's hook folder is.
    root = mkdtempSync(join(homedir(), 'orca-hook-cmd-'))
    server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', async () => {
        const post: Post = {
          headers: request.headers,
          form: new URLSearchParams(Buffer.concat(chunks).toString('utf8')),
          config: '',
          access: ''
        }
        posts.push(post)
        const [folder] = looks ? configFolders() : []
        if (folder) {
          const cwd = join(hooks, folder)
          post.config = readFileSync(join(cwd, 'curl.cfg'), 'utf8')
          // Named from its folder: icacls prints a path in the console's code page.
          const { stdout } = await promisify(execFile)('icacls.exe', ['curl.cfg'], { cwd })
          post.access = stdout.replace('curl.cfg', '')
        }
        if (answers) {
          response.end('{}')
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
    const script = join(root, 'watch.ps1')
    writeFileSync(
      script,
      `while ($true) {
  Get-CimInstance -Query "SELECT Name,CommandLine FROM Win32_Process WHERE Name='curl.exe' OR Name='cmd.exe' OR Name='more.com' OR Name='findstr.exe'" |
    ForEach-Object { [Console]::Out.WriteLine($_.Name + ' ' + $_.CommandLine) }
  [Console]::Out.WriteLine('looked')
}`
    )
    watcher = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script],
      {
        stdio: ['ignore', 'pipe', 'inherit']
      }
    )
    await new Promise<void>((resolve) => {
      watcher.stdout?.on('data', (chunk: Buffer) => {
        commandLines.push(...chunk.toString('utf8').split(/\r?\n/u))
        resolve()
      })
    })
    // PowerShell's first process query on a cold runner takes seconds.
  }, 60_000)

  afterAll(async () => {
    watcher?.kill()
    server?.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  beforeEach(() => {
    posts = []
    commandLines = []
    answers = true
    looks = true
  })
  afterEach(() => {
    // Whatever a case did, no process of it showed a token.
    expect(commandLines.filter((line) => /token-(3f9c2a|81be47)/u.test(line))).toEqual([])
  })

  /** Runs `name` as an agent does, from the hook folder of a user whose folder is `user`. */
  async function run(
    name: Script,
    user: string,
    env: Record<string, string | undefined> = {}
  ): Promise<{ code: number | null; output: string }> {
    const home = join(root, user)
    hooks = join(home, '.orca', 'agent-hooks')
    const temp = join(home, 'AppData', 'Local', 'Temp')
    rmSync(home, { recursive: true, force: true })
    mkdirSync(hooks, { recursive: true })
    mkdirSync(temp, { recursive: true })
    const file = join(hooks, 'sample-hook.cmd')
    writeFileSync(file, SCRIPTS[name]())
    const clean = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !/^(ORCA|CLAUDE|CODEX|CURSOR|GROK|DEVIN)/iu.test(key)
      )
    )
    const child = spawn('cmd.exe', ['/d', '/s', '/c', `""${file}""`], {
      windowsVerbatimArguments: true,
      env: {
        ...clean,
        TEMP: temp,
        TMP: temp,
        SAMPLE_PAYLOAD: PAYLOAD,
        ORCA_AGENT_HOOK_PORT: String(port),
        ORCA_AGENT_HOOK_TOKEN: HOOK_TOKEN,
        ORCA_AGENT_LAUNCH_TOKEN: LAUNCH_TOKEN,
        ORCA_PANE_KEY: PANE,
        ...env
      }
    })
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')))
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')))
    child.stdin.on('error', () => {})
    child.stdin.end(PAYLOAD)
    const code = await new Promise<number | null>((resolve) => child.once('close', resolve))
    return { code, output }
  }

  function expectPost(name: Script): void {
    expect(posts).toHaveLength(1)
    const [post] = posts
    expect(post?.headers['x-orca-agent-hook-token']).toBe(HOOK_TOKEN)
    expect(post?.form.get('launchToken')).toBe(name === 'the status line' ? null : LAUNCH_TOKEN)
    expect(post?.form.get('paneKey')).toBe(PANE)
    expect(post?.form.get('payload')?.trim()).toBe(PAYLOAD)
  }

  it.each(['ann', 'Zo\u00eb'])('DIAG old findstr in %s', async (user) => {
    await run('DIAG old findstr', user)
    console.log('DIAG', user, 'posts', posts.length)
  })

  describe.each(FOLDERS)('for a user folder named %s', (user) => {
    it.each(NAMES)('%s arrives with its tokens and leaves no file', async (name) => {
      const ran = await run(name, user)
      expect(ran.code, ran.output).toBe(0)
      expect(ran.output.trim()).toBe(name === 'a hook' ? '{}' : '')
      expectPost(name)
      expect(posts[0]?.config).toContain(HOOK_TOKEN)
      // The user, the system and the computer's administrators, as for any file of the user's own.
      const others = (posts[0]?.access ?? '')
        .split(/\r?\n/u)
        .filter((line) => /:\(/u.test(line))
        .map((line) => line.trim().replace(/:\(.*$/u, ''))
        .filter(
          (who) =>
            !who.toLowerCase().endsWith(`\\${userInfo().username.toLowerCase()}`) &&
            !['NT AUTHORITY\\SYSTEM', 'BUILTIN\\Administrators'].includes(who)
        )
      expect(posts[0]?.access).toMatch(/:\(/u)
      expect(others).toEqual([])
      expect(configFolders()).toEqual([])
    })
  })

  it.each(NAMES)('%s ends and leaves no file when the server does not answer', async (name) => {
    answers = false
    const ran = await run(name, 'Ann Lee')
    expect(ran.code, ran.output).toBe(0)
    expectPost(name)
    expect(configFolders()).toEqual([])
    // curl waited 1.5 s for the answer, so the watcher saw it.
    expect(commandLines.filter((line) => /^curl\.exe .* -K /u.test(line))).not.toEqual([])
  })

  it.each(NAMES)('%s ends and leaves no file when nothing listens', async (name) => {
    const ran = await run(name, 'Ann Lee', { ORCA_AGENT_HOOK_PORT: '9' })
    expect(ran.code, ran.output).toBe(0)
    expect(posts).toEqual([])
    expect(configFolders()).toEqual([])
  })

  it.each(['a hook', 'the status line'] as const)(
    "%s without a launch token uses Orca's endpoint.curl and writes nothing",
    async (name) => {
      const endpoint = join(root, 'endpoint & co')
      const file = join(endpoint, 'endpoint.cmd')
      writeEndpointFile(endpoint, file, {
        port,
        token: HOOK_TOKEN,
        env: 'production',
        version: '1'
      })
      const ran = await run(name, 'Ann Lee', {
        ORCA_AGENT_HOOK_ENDPOINT: file,
        ORCA_AGENT_HOOK_TOKEN: 'stale',
        ORCA_AGENT_LAUNCH_TOKEN: undefined
      })
      expect(ran.code, ran.output).toBe(0)
      expect(posts).toHaveLength(1)
      expect(posts[0]?.headers['x-orca-agent-hook-token']).toBe(HOOK_TOKEN)
      expect(posts[0]?.config).toBe('')
    }
  )

  it('four hooks of one moment each post their own', async () => {
    await run('a hook', 'Ann Lee')
    posts = []
    looks = false
    const all = await Promise.all([1, 2, 3, 4].map(() => runAgain()))
    expect(all).toEqual([0, 0, 0, 0])
    expect(posts.map((post) => post.form.get('launchToken'))).toEqual(Array(4).fill(LAUNCH_TOKEN))
    expect(configFolders()).toEqual([])
  })

  /** The hook of the last run once more, beside others. */
  function runAgain(): Promise<number | null> {
    const child = spawn('cmd.exe', ['/d', '/s', '/c', `""${join(hooks, 'sample-hook.cmd')}""`], {
      windowsVerbatimArguments: true,
      stdio: ['pipe', 'ignore', 'ignore'],
      env: {
        ...process.env,
        ORCA_AGENT_HOOK_PORT: String(port),
        ORCA_AGENT_HOOK_TOKEN: HOOK_TOKEN,
        ORCA_AGENT_LAUNCH_TOKEN: LAUNCH_TOKEN,
        ORCA_PANE_KEY: PANE
      }
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(PAYLOAD)
    return new Promise((resolve) => child.once('close', resolve))
  }
})
