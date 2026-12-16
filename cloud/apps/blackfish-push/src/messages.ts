// The send request the desktop makes. push-contract's PushNotificationSchema, plus the badge kind
// the shipped desktop already sends (src/main/runtime/push/push-badge-delivery.ts): upstream's
// hosted gateway accepts it, but the public contract does not describe it yet.
import { z } from 'zod'
import { PushAgentStateSchema, PushNotificationSourceSchema } from '../../../packages/push-contract/src/device-registration-messages'
import { PUSH_LIMITS } from '../../../packages/push-contract/src/push-limits'
import { OpaqueIdSchema, SequenceSchema } from '../../../packages/push-contract/src/wire-scalars'

export const BADGE_MAX = 99_999

export const BlackfishPushNotificationSchema = z
  .object({
    notificationId: z.string().min(1).max(2048).regex(/^[\x20-\x7e]+$/).optional(),
    notificationSeq: SequenceSchema,
    notificationEpoch: OpaqueIdSchema,
    source: PushNotificationSourceSchema,
    sound: z.boolean().optional(),
    kind: z.enum(['alert', 'dismiss', 'badge']).optional(),
    badge: z.number().int().min(0).max(BADGE_MAX).optional(),
    expiresAt: z.number().int().positive().optional(),
    agentState: PushAgentStateSchema.nullable(),
    title: z.string().min(1).max(PUSH_LIMITS.titleMaxChars),
    body: z.string().max(PUSH_LIMITS.bodyMaxChars),
    worktreeId: z.string().min(1).max(2048).optional(),
    paneKey: z.string().min(1).max(2048).optional(),
    executionHost: z.string().max(2048).regex(/^runtime:[^|\s]+$/).optional()
  })
  .strict()
  .refine((n) => n.kind !== 'dismiss' || Boolean(n.notificationId), { message: 'dismiss requires notificationId' })
  .refine((n) => n.kind !== 'badge' || n.badge !== undefined, { message: 'badge requires a count' })
  .refine((n) => new TextEncoder().encode(JSON.stringify(n)).byteLength <= 3000, {
    message: 'notification exceeds provider payload budget'
  })

export const BlackfishPushSendRequestSchema = z
  .object({
    v: z.literal(1),
    registrationIds: z
      .array(OpaqueIdSchema)
      .min(1)
      .max(PUSH_LIMITS.maxRegistrationIdsPerSend)
      .transform((ids) => [...new Set(ids)]),
    notification: BlackfishPushNotificationSchema
  })
  .strict()

export type BlackfishPushNotification = z.infer<typeof BlackfishPushNotificationSchema>
export type PushSendStatus = 'queued' | 'dead' | 'rate_limited' | 'error'
