// BAD-2102: an agent's github.submitPRReview waits for a person, and the app's window, a paired window
// and a phone send it at once. Through the runtime socket with the owner's token, the RPC admission and
// the real GitHub methods; only the runtime's GitHub write is a stand-in. BAD-2123: the same for the
// merges, github.mergePR, github.setPRAutoMerge and gitlab.mergeMR.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { GITHUB_METHODS } from '../../runtime/rpc/methods/source-control/github/github'
import { GITLAB_METHODS } from '../../runtime/rpc/methods/source-control/gitlab/gitlab'
import { RuntimeClient } from '../../../cli/runtime/client'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'

const APPROVE = {
  repo: 'repo-heron',
  prNumber: 12,
  prRepo: { owner: 'heron', repo: 'nest' },
  reviewEvent: 'APPROVE',
  body: '',
  commitId: 'a'.repeat(40)
}

let rpcDir: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let sent: string[]

beforeEach(async () => {
  rpcDir = mkdtempSync(join(tmpdir(), 'orca-github-review-person-'))
  runtime = new OrcaRuntimeService()
  sent = []
  vi.spyOn(runtime, 'submitRepoPRReview').mockImplementation(async (_repo, input) => {
    sent.push(input.event)
    return { ok: true }
  })
  vi.spyOn(runtime, 'mergeRepoPR').mockImplementation(async (_repo, prNumber) => {
    sent.push(`merge ${prNumber}`)
    return { ok: true }
  })
  vi.spyOn(runtime, 'setRepoPRAutoMerge').mockImplementation(async (_repo, prNumber, enabled) => {
    sent.push(`auto-merge ${prNumber} ${enabled}`)
    return { ok: true }
  })
  vi.spyOn(runtime, 'mergeGitLabRepoMR').mockImplementation(async (_repo, iid) => {
    sent.push(`merge !${iid}`)
    return { ok: true }
  })
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...GITHUB_METHODS, ...GITLAB_METHODS],
    userDataPath: rpcDir
  })
  await server.start()
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  vi.restoreAllMocks()
  await server.stop()
  rmSync(rpcDir, { recursive: true, force: true })
})

const cliCall = (params: unknown, method = 'github.submitPRReview') =>
  new RuntimeClient(rpcDir, 10_000, null, null).call(method, params)

const PEOPLE = [
  { caller: { kind: 'desktop' } },
  { caller: { kind: 'paired-device', deviceId: 'window-1' }, clientKind: 'runtime' },
  { caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' }
] as const

describe("an agent's pull request review needs a person (BAD-2102)", () => {
  it('is refused on a host with no window, and posts nothing', async () => {
    await expect(cliCall(APPROVE)).rejects.toThrow(/needs a person/)
    expect(sent).toEqual([])
  })

  it('asks with the verdict, the pull request and the text, and posts only after Allow', async () => {
    const asks: PairingPersonAsk[] = []
    let allow = false
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return allow
    })
    await expect(cliCall(APPROVE)).rejects.toThrow(/needs a person/)
    expect(sent).toEqual([])
    allow = true
    await cliCall({ ...APPROVE, reviewEvent: 'COMMENT', body: 'Looks\u202e fine' })
    expect(sent).toEqual(['COMMENT'])
    expect(asks.map((ask) => [ask.action, ask.detail])).toEqual([
      ['github-review', 'Approve pull request #12 of heron/nest as your GitHub login.'],
      [
        'github-review',
        'Post a review comment on pull request #12 of heron/nest as your GitHub login, saying: Looks  fine.'
      ]
    ])
  })

  it('goes at once from the Orca window, a paired window and a phone', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    for (const options of PEOPLE) {
      const response = await new RpcDispatcher({ runtime, methods: GITHUB_METHODS }).dispatch(
        { id: '1', authToken: 'owner', method: 'github.submitPRReview', params: APPROVE },
        options
      )
      expect(response.ok, options.caller.kind).toBe(true)
    }
    expect(sent).toHaveLength(3)
    expect(confirm).not.toHaveBeenCalled()
  })
})

const NEST = { repo: 'repo-heron', prNumber: 12, prRepo: { owner: 'heron', repo: 'nest' } }
const MERGES = [
  [
    'github.mergePR',
    { ...NEST, method: 'squash' },
    'merge 12',
    'Merge pull request #12 of heron/nest (squash) as your GitHub login.'
  ],
  [
    'github.setPRAutoMerge',
    { ...NEST, enabled: true },
    'auto-merge 12 true',
    'Turn on auto-merge for pull request #12 of heron/nest as your GitHub login: GitHub merges it once its checks pass.'
  ],
  [
    'gitlab.mergeMR',
    { repo: 'repo-heron', iid: 7, projectRef: { host: 'gitlab.example', path: 'heron/nest' } },
    'merge !7',
    'Merge merge request !7 of gitlab.example/heron/nest as your GitLab login.'
  ]
] as const

describe("an agent's merge needs a person (BAD-2123)", () => {
  it.each(MERGES)(
    '%s is refused with no window, and merges only after Allow',
    async (method, params, merged, question) => {
      await expect(cliCall(params, method)).rejects.toThrow(/needs a person/)
      const asks: PairingPersonAsk[] = []
      let allow = false
      setForkPairingPersonConfirm(async (ask) => {
        asks.push(ask)
        return allow
      })
      await expect(cliCall(params, method)).rejects.toThrow(/needs a person/)
      expect(sent).toEqual([])
      allow = true
      await cliCall(params, method)
      expect(sent).toEqual([merged])
      expect(asks.map((ask) => [ask.action, ask.detail])).toEqual([
        ['pr-merge', question],
        ['pr-merge', question]
      ])
    }
  )

  it.each(MERGES)(
    '%s goes at once from the Orca window, a paired window and a phone',
    async (method, params, merged) => {
      const confirm = vi.fn(async () => false)
      setForkPairingPersonConfirm(confirm)
      const methods = [...GITHUB_METHODS, ...GITLAB_METHODS]
      for (const options of PEOPLE) {
        const response = await new RpcDispatcher({ runtime, methods }).dispatch(
          { id: '1', authToken: 'owner', method, params },
          options
        )
        expect(response.ok, options.caller.kind).toBe(true)
      }
      expect(sent).toEqual([merged, merged, merged])
      expect(confirm).not.toHaveBeenCalled()
    }
  )
})
