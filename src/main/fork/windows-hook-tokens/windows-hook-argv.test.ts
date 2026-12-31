// BAD-2327: a Windows hook that runs without the native helper hands curl its tokens in a config file,
// never on the command line, where every program of the computer can read them. The text of the real
// scripts, since only cmd.exe runs them.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildWindowsAgentHookPostCommand } from '../../agent-hooks/installation/commands/windows-agent-hook-post-command'
import { getManagedScript as claude } from '../../claude/hooks/hook-script'
import { getManagedStatusLineScript as statusLine } from '../../claude/hooks/statusline-script'
import { getManagedScript as codex } from '../../codex/hooks/definitions/codex-hook-script'
import { buildCommandCodeManagedScript as commandCode } from '../../command-code/command-code-managed-script'
import { getManagedScript as copilot } from '../../copilot/copilot-managed-script'
import { getManagedScript as cursor } from '../../cursor/hook-script'
import { getManagedScript as gemini } from '../../gemini/hook-service'
import { getGrokManagedScript as grok } from '../../grok/grok-hook-script'

beforeEach(() => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
})
afterEach(() => {
  vi.restoreAllMocks()
})

const TOKEN = /[%!]ORCA_AGENT_(HOOK|LAUNCH)_TOKEN[%!]/u
/** The script's commands, a `^` at a line's end joining the next one. */
const commands = (script: string): string[] => script.replaceAll('^\r\n', '').split('\r\n')
const jcodeForm = (): string =>
  buildWindowsAgentHookPostCommand('jcode', {
    delayedExpansion: true,
    stdinFile: '!SAMPLE_FILE!',
    fallbackBeforeCurl: ['setlocal EnableDelayedExpansion']
  })

it.each([
  ['claude', claude],
  ['codex', codex],
  ['command-code', commandCode],
  ['copilot', copilot],
  ['cursor', cursor],
  ['gemini', gemini],
  ['grok', grok],
  ['jcode', jcodeForm],
  ["Claude's status line", statusLine]
])('%s puts no token on the command line of curl', (_name, script) => {
  const lines = commands(script())
  const curl = lines.filter((line) => line.includes('curl.exe'))
  expect(curl).toHaveLength(1)
  expect(curl[0]).toMatch(/ -K "[%!]ORCA_HOOK_CURL_CFG[%!]"/u)
  expect(curl[0]).not.toMatch(TOKEN)
  // A token is named only where it is looked for and where cmd itself writes the file.
  const elsewhere = lines.filter(
    (line) =>
      TOKEN.test(line) && !/^if "%\w+%"==""/u.test(line) && !/^ {2}>>?"[^"]+" echo /u.test(line)
  )
  expect(elsewhere).toEqual([])
})

it('writes both tokens to a file of its own beside the script, and removes it after the post', () => {
  const lines = commands(buildWindowsAgentHookPostCommand('gemini'))
  const from = lines.indexOf('set "ORCA_HOOK_CURL_STEM=%~dp0curl-%RANDOM%-%RANDOM%"')
  const post = lines.findIndex((line) => line.includes('curl.exe'))
  expect(from).toBeGreaterThan(-1)
  expect(lines.slice(from + 1, post)).toEqual([
    'set "ORCA_HOOK_CURL_CFG="',
    'set "ORCA_HOOK_CURL_DIR="',
    'if not defined ORCA_AGENT_LAUNCH_TOKEN if defined ORCA_AGENT_HOOK_CURL_CONFIG if exist "%ORCA_AGENT_HOOK_CURL_CONFIG%" set "ORCA_HOOK_CURL_CFG=%ORCA_AGENT_HOOK_CURL_CONFIG%"',
    'if not defined ORCA_HOOK_CURL_CFG for /L %%i in (1,1,9) do if not defined ORCA_HOOK_CURL_DIR (mkdir "%ORCA_HOOK_CURL_STEM%-%%i" 2>nul && set "ORCA_HOOK_CURL_DIR=%ORCA_HOOK_CURL_STEM%-%%i")',
    'if defined ORCA_HOOK_CURL_DIR (',
    '  >"%ORCA_HOOK_CURL_DIR%\\curl.cfg" echo header = "X-Orca-Agent-Hook-Token: %ORCA_AGENT_HOOK_TOKEN%"',
    '  >>"%ORCA_HOOK_CURL_DIR%\\curl.cfg" echo data-urlencode = "launchToken=%ORCA_AGENT_LAUNCH_TOKEN%"',
    ') 2>nul',
    'if defined ORCA_HOOK_CURL_DIR if exist "%ORCA_HOOK_CURL_DIR%\\curl.cfg" set "ORCA_HOOK_CURL_CFG=%ORCA_HOOK_CURL_DIR%\\curl.cfg"',
    'if defined ORCA_HOOK_CURL_CFG ('
  ])
  expect(lines.slice(post + 1)).toEqual([
    ')',
    'if defined ORCA_HOOK_CURL_DIR del "%ORCA_HOOK_CURL_DIR%\\curl.cfg" >nul 2>nul',
    'if defined ORCA_HOOK_CURL_DIR rmdir "%ORCA_HOOK_CURL_DIR%" >nul 2>nul'
  ])
})
