// BAD-2164: a paired phone reads the computer's skill links, and may not stop one.
import { expect, it, vi } from 'vitest'
import { FORK_SKILL_SHARES_LIST_METHOD } from '#shared/fork/skill-shares-wire'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { ARTIFACT_METHODS } from '../../runtime/rpc/methods/artifacts/artifacts'
import { FORK_CHAT_HANDOFF_METHODS } from '../../runtime/rpc/methods/fork/fork-chat-handoff'

it('answers a phone with each link and nothing else, and passes on a missing sign-in', async () => {
  const runtime = new OrcaRuntimeService()
  const shares = vi.spyOn(runtime, 'listOwnedSkillShares').mockResolvedValue({
    status: 'ok',
    value: [
      {
        id: 'share-1',
        packageId: 'package-1',
        name: 'garden-notes',
        description: 'Private words about the garden',
        url: 'https://share.example.test/skills/share/share-1',
        createdAt: '2026-03-01T10:00:00.000Z'
      }
    ]
  })
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...FORK_CHAT_HANDOFF_METHODS, ...ARTIFACT_METHODS]
  })
  const ask = (method: string, params: unknown = null) =>
    dispatcher.dispatch(
      { id: 'phone-1', method, params, authToken: 'token' },
      { clientKind: 'mobile', clientId: 'phone' }
    )

  expect(await ask(FORK_SKILL_SHARES_LIST_METHOD)).toMatchObject({
    ok: true,
    result: {
      status: 'ok',
      value: [
        {
          name: 'garden-notes',
          url: 'https://share.example.test/skills/share/share-1',
          createdAt: '2026-03-01T10:00:00.000Z'
        }
      ]
    }
  })
  expect(JSON.stringify(await ask(FORK_SKILL_SHARES_LIST_METHOD))).not.toContain('Private words')

  shares.mockResolvedValue({ status: 'reconnect-required' })
  expect(await ask(FORK_SKILL_SHARES_LIST_METHOD)).toMatchObject({
    ok: true,
    result: { status: 'reconnect-required' }
  })
  expect(await ask('artifacts.delete', { id: 'a-page' })).toMatchObject({ ok: false })
})
