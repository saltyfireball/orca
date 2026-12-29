// The owner's deputy (BAD-1505, FORK.md "The owner's deputy"): `fork.deputy.act`. The deputy bot's
// own chat asks its host; that host checks the grant, then runs the act here or relays it to a paired
// server over its own pairing, which takes a relayed act only from a paired Orca's runtime. Automation
// acts run the real automation methods, inside the deputy's scope so a save records "BOT for OWNER";
// a bot is made as the Create bot card makes one. Each act is logged on every host it touches.
import {
  FORK_DEPUTY_ACT_METHOD,
  FORK_DEPUTY_REFUSAL,
  ForkDeputyBotCreateSchema,
  type ForkDeputyActParams,
  type ForkDeputyActResult,
  type ForkDeputyActor,
  type ForkDeputyLogEntry
} from '../../../shared/fork/deputy'
import { getCompiledSchema } from '../../schema-validation/zod-schema-compilation'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import {
  eraseRpcMethods,
  formatZodError,
  InvalidArgumentError,
  type RpcContext,
  type RpcMethod
} from '../../runtime/rpc/core'
import { shortHostName } from '../card-routing/card-route-start'
import { forkDeputyCreateParams, forkDeputyUpdateParams } from './deputy-bot-automation-params'
import { forkDeputyCreateBot } from './deputy-bot-create'
import { forkDeputyOfSession, forkDeputyRelayAllowed, runAsForkDeputy } from './deputy-grant'
import { recordForkDeputyAct } from './deputy-log'

/** A template install can take a while on a slow server. */
const RELAY_TIMEOUT_MS = 90_000

let automationMethods: ReadonlyMap<string, RpcMethod> | null = null

function automationMethod(name: string): RpcMethod {
  automationMethods ??= new Map(
    eraseRpcMethods(AUTOMATION_METHODS).map((method) => [method.name, method])
  )
  const method = automationMethods.get(name)
  if (!method) {
    throw new InvalidArgumentError(`Unknown deputy action: ${name}.`)
  }
  return method
}

function actorOf(params: ForkDeputyActParams, context: RpcContext): ForkDeputyActor {
  if (params.relayed) {
    if (!forkDeputyRelayAllowed(context) || params.environment) {
      throw new InvalidArgumentError(
        `${FORK_DEPUTY_REFUSAL} A relayed act is taken only from a paired Orca.`
      )
    }
    return params.relayed
  }
  const actor = forkDeputyOfSession(context)
  if (!actor) {
    throw new InvalidArgumentError(FORK_DEPUTY_REFUSAL)
  }
  return actor
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

/** The automation or bot an act touched, for the log. */
function targetOf(params: ForkDeputyActParams, result: unknown): ForkDeputyLogEntry['target'] {
  const answer = record(result)
  const made = record(answer?.automation) ?? record(answer?.bot) ?? record(answer?.run)
  const id = made?.id ?? params.params.id ?? params.params.automationId
  const name = made?.name ?? params.params.name
  const target = {
    ...(typeof id === 'string' ? { id } : {}),
    ...(typeof name === 'string' ? { name: name.slice(0, 200) } : {})
  }
  return Object.keys(target).length > 0 ? target : undefined
}

/** A bot automation runs with the bot's own agent, session and folder: what the caller sent for
 *  them is dropped, not refused (a deputy's client always sends an agent). */
function botAutomationParams(
  params: ForkDeputyActParams,
  context: RpcContext
): Record<string, unknown> {
  if (params.action === 'automation.create') {
    return forkDeputyCreateParams(context.runtime, params.params)
  }
  if (params.action === 'automation.update') {
    return forkDeputyUpdateParams(context.runtime, params.params)
  }
  return params.params
}

async function actHere(
  params: ForkDeputyActParams,
  context: RpcContext,
  actor: ForkDeputyActor
): Promise<unknown> {
  if (params.action === 'bots.create') {
    const parsed = ForkDeputyBotCreateSchema.safeParse(params.params)
    if (!parsed.success) {
      throw new InvalidArgumentError(formatZodError(parsed.error))
    }
    return { bot: await forkDeputyCreateBot(context.runtime, parsed.data, actor) }
  }
  const method = automationMethod(params.action)
  const raw = botAutomationParams(params, context)
  const parsed = method.params
    ? getCompiledSchema(method.params).safeParse(raw)
    : { success: true as const, data: undefined }
  if (!parsed.success) {
    throw new InvalidArgumentError(formatZodError(parsed.error))
  }
  return runAsForkDeputy(actor, () => method.handler(parsed.data, context))
}

async function relay(
  params: ForkDeputyActParams & { environment: string },
  context: RpcContext,
  actor: ForkDeputyActor
): Promise<unknown> {
  const answer = record(
    await context.runtime.parts.orchestration.callOrchestrationWorkerServer(
      params.environment,
      FORK_DEPUTY_ACT_METHOD,
      {
        action: params.action,
        params: params.params,
        relayed: { ...actor, host: shortHostName() }
      },
      RELAY_TIMEOUT_MS
    )
  )
  return answer && 'result' in answer ? answer.result : answer
}

/** Reads are not acts: the log keeps what changed. */
const READS: ReadonlySet<string> = new Set([
  'automation.list',
  'automation.show',
  'automation.runs'
])

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500)
}

export async function forkDeputyAct(
  params: ForkDeputyActParams,
  context: RpcContext
): Promise<ForkDeputyActResult> {
  const actor = actorOf(params, context)
  const environment = params.relayed ? undefined : params.environment
  const entry = {
    action: params.action,
    bot: actor.bot,
    botId: actor.botId,
    ...(actor.ownerName ? { ownerName: actor.ownerName } : {}),
    ...(environment ? { environment } : {}),
    ...(params.relayed?.host ? { relayedFrom: params.relayed.host } : {})
  }
  const run = () =>
    environment
      ? relay({ ...params, environment }, context, actor)
      : actHere(params, context, actor)
  if (READS.has(params.action)) {
    return { result: await run(), ...(environment ? { environment } : {}) }
  }
  try {
    const result = await run()
    await recordForkDeputyAct({
      ...entry,
      at: Date.now(),
      target: targetOf(params, result),
      ok: true
    })
    return { result, ...(environment ? { environment } : {}) }
  } catch (error) {
    await recordForkDeputyAct({
      ...entry,
      at: Date.now(),
      target: targetOf(params, undefined),
      ok: false,
      error: errorText(error)
    })
    throw error
  }
}
