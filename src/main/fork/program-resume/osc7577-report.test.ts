import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createOsc7577Scanner } from './osc7577-scanner'
import { readOsc7577Report } from './osc7577-report'
import { programResumeLine } from './program-resume-command'

// The protocol's own examples (rev 0.5), recorded byte for byte with its test token and real macs.
const TOKEN = 'dummy-token-replace-me'
const NOW = 1795543200
const NVIM =
  '\x1b]7577;pid=74877:time=1795543200:argv=bnZpbQ==,LVM=,L2hvbWUvdXNlci8ubG9jYWwvc3RhdGUvbnZpbS9zZXNzaW9ucy84ZjJjMWQudmlt:mac=9dbb99bfb856749a87563839d7ce9062818d78cf25909db93f309e0cd3b1909b\x1b\\'
const NVIM_CLEAR =
  '\x1b]7577;pid=74877:time=1795543200:clear=1:mac=c30603369f98fef581a4098be889175b0c74f0641e49f8b25f4326cb38f97c93\x1b\\'
const LAZYGIT =
  '\x1b]7577;pid=74877:time=1795543200:argv=bGF6eWdpdA==:cwd=L2hvbWUvdXNlci9zcmMvcHJvamVjdA==:mac=35cb909805c380336efd3689a125acc774a9dec8422a1d21492ebec06ca758e1\x1b\\'

function read(stream: string, token = TOKEN, now = NOW) {
  const scanner = createOsc7577Scanner()
  return scanner.scan(stream).map((body) => readOsc7577Report(body, token, now))
}

function signed(body: string): string {
  const mac = createHash('sha256').update(`${body}:${TOKEN}`).digest('hex')
  return `${body}:mac=${mac}`
}

describe('OSC 7577 reports through the scanner', () => {
  it('reads the recorded examples, split at every byte between chunks', () => {
    const stream = `shell output ${NVIM} more ${LAZYGIT}\x07 ${NVIM_CLEAR}`
    for (let cut = 0; cut <= stream.length; cut++) {
      const scanner = createOsc7577Scanner()
      const bodies = [...scanner.scan(stream.slice(0, cut)), ...scanner.scan(stream.slice(cut))]
      expect(bodies.map((body) => readOsc7577Report(body, TOKEN, NOW))).toEqual([
        {
          kind: 'record',
          pid: 74877,
          time: NOW,
          argv: ['nvim', '-S', '/home/user/.local/state/nvim/sessions/8f2c1d.vim'],
          cwd: null
        },
        { kind: 'record', pid: 74877, time: NOW, argv: ['lazygit'], cwd: '/home/user/src/project' },
        { kind: 'clear', pid: 74877, time: NOW }
      ])
      expect(scanner.idle()).toBe(true)
    }
  })

  it('ignores a report with another token, outside the time window, or with no final mac', () => {
    expect(read(NVIM, 'another-token-of-22-chars')).toEqual([{ kind: 'ignored', reason: 'mac' }])
    expect(read(NVIM, TOKEN, NOW + 61)).toEqual([{ kind: 'ignored', reason: 'time' }])
    expect(read(NVIM, TOKEN, NOW - 60)[0].kind).toBe('record')
    expect(read('\x1b]7577;pid=74877:time=1795543200:argv=bnZpbQ==\x07')[0].kind).toBe('ignored')
    const macFirst = signed('pid=1:time=1795543200:argv=bnZpbQ==').replace(
      /^(.*):(mac=.*)$/,
      '$2:$1'
    )
    expect(read(`\x1b]7577;${macFirst}\x07`)[0].kind).toBe('ignored')
  })

  it("rejects the protocol's invalid examples with their owner", () => {
    const cases = [
      'pid=74877:time=1795543200:argv=Li9ydW4uc2g=',
      'pid=74877:time=1795543200:argv=bnZpbQ==:clear=1',
      'pid=74877:time=1795543200:argv=bnZpbQ==:cwd=cHJvamVjdA==',
      'pid=74877:time=1795543200:argv=bnZpbQ==:need=later',
      'pid=74877:time=1795543200:argv=bnZpbQ==:argv=bnZpbQ==',
      'pid=74877:time=1795543200:argv=bnZp=bQ==',
      'pid=74877:time=1795543200:argv=LW4=',
      'pid=74877:time=1795543200:argv=',
      // A newline inside an element.
      `pid=74877:time=1795543200:argv=${Buffer.from('a\nb').toString('base64')}`
    ]
    for (const body of cases) {
      expect(read(`\x1b]7577;${signed(body)}\x07`)).toEqual([
        expect.objectContaining({ kind: 'rejected', pid: 74877 })
      ])
    }
    expect(read(`\x1b]7577;${signed('time=1795543200:argv=bnZpbQ==')}\x07`)).toEqual([
      expect.objectContaining({ kind: 'rejected', pid: null })
    ])
  })

  it('keeps unknown keys and empty later arguments, and drops cut or oversized frames', () => {
    const body = signed('pid=9:time=1795543200:argv=bnZpbQ,:later=x:need=cwd')
    expect(read(`\x1b]7577;${body}\x07`)).toEqual([
      { kind: 'record', pid: 9, time: NOW, argv: ['nvim', ''], cwd: null }
    ])
    expect(read(`\x1b]7577;${body}\x18 then ${NVIM}`).map((outcome) => outcome.kind)).toEqual([
      'record'
    ])
    const oversized = `\x1b]7577;${'a'.repeat(5000)}\x07`
    expect(read(`${oversized}${NVIM}`).map((outcome) => outcome.kind)).toEqual(['record'])
  })

  it('reads what pi 1.7.0 wrote to a pty, and types it back as one quoted line', () => {
    // Recorded from `pi --session <file>` in a pty whose OSC7577_TOKEN was the made-up token below.
    const recorded =
      '\x1b]7577;pid=3679438:time=1796056340:argv=cGk=,LS1zZXNzaW9uLWRpcg==,L3RtcC9jbGF1ZGUtMTAwMC9vc2M3NTc3L3J1bi9zZXNzaW9ucw==,LS1zZXNzaW9u,MDE5M2ExYjItYzNkNC03ZTVmLThhOWItMGMxZDJlM2Y0YTVi:cwd=L3RtcC9jbGF1ZGUtMTAwMC9vc2M3NTc3L3J1bg==:mac=2c130ea6bb1d02e87eddfebbece3e07a23dd70a3b515b854198aaffea6cb2d2b\x1b\\'
    const [outcome] = read(recorded, 'abcdefghijklmnopqrstuvwxyz012345', 1796056345)
    expect(outcome).toEqual({
      kind: 'record',
      pid: 3679438,
      time: 1796056340,
      argv: [
        'pi',
        '--session-dir',
        '/tmp/claude-1000/osc7577/run/sessions',
        '--session',
        '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'
      ],
      cwd: '/tmp/claude-1000/osc7577/run'
    })
    if (outcome.kind === 'record') {
      expect(programResumeLine(outcome.argv, outcome.cwd)).toBe(
        'cd /tmp/claude-1000/osc7577/run && command pi --session-dir /tmp/claude-1000/osc7577/run/sessions --session 0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'
      )
    }
  })
})
