// The computer's artifact and skill links, read on the phone (FORK.md, BAD-2164). A row the phone
// cannot read is counted, not dropped, so a list never looks shorter than it is.
import * as z from 'zod'
import { FORK_SKILL_SHARES_LIST_METHOD } from '../../../../src/shared/fork/skill-shares-wire'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { defineRpcOperation, runRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { RpcRefusedError } from '../../transport/rpc/rpc-refused-error'

export type OwnedLink = { url: string; name: string; at: string | null }
export type OwnedLinksPage = { links: OwnedLink[]; unreadable: number; nextCursor?: string }
export type OwnedLinksProblem = 'sign-in' | 'off' | 'update' | 'failed'
export type OwnedLinksRead =
  | ({ ok: true } & OwnedLinksPage)
  | { ok: false; problem: OwnedLinksProblem }

const Url = z.string().regex(/^https:\/\/\S+$/)

const Artifact = z
  .looseObject({
    shareUrl: Url,
    artifact: z.looseObject({
      slug: z.string(),
      title: z.string().nullish(),
      originalFileName: z.string().nullish(),
      updatedAt: z.string().nullish()
    })
  })
  .transform(({ shareUrl, artifact }): OwnedLink => ({
    url: shareUrl,
    name: artifact.title?.trim() || artifact.originalFileName || artifact.slug,
    at: artifact.updatedAt ?? null
  }))

const Skill = z
  .looseObject({ url: Url, name: z.string(), createdAt: z.string().nullish() })
  .transform(({ url, name, createdAt }): OwnedLink => ({ url, name, at: createdAt ?? null }))

const NotOk = z.looseObject({ status: z.enum(['reconnect-required', 'unconfigured', 'disabled']) })

const artifactLinks = defineRpcOperation({
  name: 'fork.shared-links.artifacts',
  method: 'artifacts.mobileList',
  barrier: 'on-settle',
  acceptance: 'require-result-or-throw-message',
  read: rpcResultVariant(
    'artifact-links',
    z.union([
      z.looseObject({
        status: z.literal('ok'),
        value: z.looseObject({
          artifacts: z.array(z.unknown()),
          nextCursor: z.string().min(1).nullish()
        })
      }),
      NotOk
    ])
  )
})

const skillLinks = defineRpcOperation({
  name: 'fork.shared-links.skills',
  method: FORK_SKILL_SHARES_LIST_METHOD,
  barrier: 'on-settle',
  acceptance: 'require-result-or-throw-message',
  read: rpcResultVariant(
    'skill-links',
    z.union([z.looseObject({ status: z.literal('ok'), value: z.array(z.unknown()) }), NotOk])
  )
})

function readRows(
  rows: readonly unknown[],
  row: z.ZodType<OwnedLink, unknown>
): Omit<OwnedLinksPage, 'nextCursor'> {
  const links = rows.flatMap((raw) => {
    const parsed = row.safeParse(raw)
    return parsed.success ? [parsed.data] : []
  })
  return { links, unreadable: rows.length - links.length }
}

const problemOf = (status: z.infer<typeof NotOk>['status']): OwnedLinksRead => ({
  ok: false,
  problem: status === 'disabled' ? 'off' : 'sign-in'
})

function failure(cause: unknown): OwnedLinksRead {
  const old =
    cause instanceof RpcRefusedError && isMobileMethodUnavailableError(cause.code, cause.message)
  return { ok: false, problem: old ? 'update' : 'failed' }
}

const OPTIONS = { failWhenDisconnected: true, timeoutMs: 65_000 } as const

export type ReadOwnedLinks = (client: RpcClient, cursor?: string) => Promise<OwnedLinksRead>

export const readArtifactLinks: ReadOwnedLinks = async (client, cursor) => {
  try {
    const result = await runRpcOperation(client, artifactLinks, cursor ? { cursor } : {}, OPTIONS)
    if (result.status !== 'ok') {
      return problemOf(result.status)
    }
    const { artifacts, nextCursor } = result.value
    return {
      ok: true,
      ...readRows(artifacts, Artifact),
      ...(nextCursor && nextCursor !== cursor ? { nextCursor } : {})
    }
  } catch (cause) {
    return failure(cause)
  }
}

export const readSkillLinks: ReadOwnedLinks = async (client) => {
  try {
    const result = await runRpcOperation(client, skillLinks, null, OPTIONS)
    return result.status === 'ok'
      ? { ok: true, ...readRows(result.value, Skill) }
      : problemOf(result.status)
  } catch (cause) {
    return failure(cause)
  }
}
