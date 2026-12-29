// `orca bot create --offer`: shows the owner a card proposing a new bot, which creates nothing until
// they press Create bot. Creating a bot is the owner's, in Orca, or (BAD-1505) the owner's deputy's.
import * as z from 'zod'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BOT_AGENTS, isBotAgent, type BotAgent } from '../../shared/bot-types'
import {
  BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY,
  BOTS_CREATE_OFFER_DESTINATION_RUNTIME_CAPABILITY,
  BOTS_CREATE_OFFER_LAUNCH_RUNTIME_CAPABILITY
} from '../../shared/bot-runtime-capabilities'
import { applyBotAgentSetupEdit } from './bot-agent-setup-edit'
import { BOT_TEMPLATES, botTemplate } from '../../shared/bots/create/bot-templates'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getPresentStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import { callBots } from './bot-client'
import { callForkDeputyAct } from '../fork/deputy-handlers'
import { handedWorkspacesOf } from './bot-create-workspaces'

function parseHostStatusCapabilities(raw: unknown): readonly string[] | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
  if (!('capabilities' in raw) || raw.capabilities === undefined) {
    return []
  }
  if (!Array.isArray(raw.capabilities)) {
    return null
  }
  const result: string[] = []
  for (let i = 0; i < raw.capabilities.length; i += 1) {
    const entry: unknown = raw.capabilities[i]
    if (typeof entry !== 'string') {
      return null
    }
    result.push(entry)
  }
  return result
}

function agentFlag(value: string | undefined): BotAgent | undefined {
  if (value !== undefined && !isBotAgent(value)) {
    throw new RuntimeClientError('invalid_argument', `--agent is one of: ${BOT_AGENTS.join(', ')}`)
  }
  return value
}

function createOffer(client: RuntimeClient, params: RpcSendParams<'bots.createOffer'>) {
  if (params.agent === undefined && params.launch === undefined && params.on === undefined) {
    return callBots(client, 'bots.createOffer', params)
  }
  return client.call('bots.createOffer', params, {
    requestSelection: {
      paramsForStatus: (raw) => {
        const capabilities = parseHostStatusCapabilities(raw)
        if (capabilities === null) {
          throw new RuntimeClientError(
            'invalid_runtime_response',
            'The Orca host returned an invalid status response.'
          )
        }
        if (
          params.on !== undefined &&
          !capabilities.includes(BOTS_CREATE_OFFER_DESTINATION_RUNTIME_CAPABILITY)
        ) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'The Orca running this chat can’t put a server on a bot offer yet. Update Orca there before using --on.'
          )
        }
        if (
          params.launch !== undefined &&
          !capabilities.includes(BOTS_CREATE_OFFER_LAUNCH_RUNTIME_CAPABILITY)
        ) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca can’t put a model or effort on a card yet. Update Orca, or leave out --model and --effort.'
          )
        }
        if (
          params.agent !== undefined &&
          !capabilities.includes(BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY)
        ) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca can’t put an agent on a card yet. Update Orca, or leave out --agent.'
          )
        }
        return params
      }
    }
  })
}

/** What the flags propose: the same bot for a card and for the deputy's create (BAD-1505). */
async function proposalOf({ flags, client }: Parameters<CommandHandler>[0], forOffer: boolean) {
  const agent = agentFlag(getOptionalStringFlag(flags, 'agent'))
  const model = getPresentStringFlag(flags, 'model')
  const effort = getPresentStringFlag(flags, 'effort')
  if (model?.trim() === '' || effort?.trim() === '') {
    throw new RuntimeClientError('invalid_argument', 'Invalid launch choice')
  }
  const launch =
    model !== undefined || effort !== undefined
      ? applyBotAgentSetupEdit({ agent }, { kind: 'set', model, effort })?.launch
      : undefined
  const on = flags.has('on') ? getRequiredStringFlag(flags, 'on') : undefined
  const templateId = getOptionalStringFlag(flags, 'template')
  const template = templateId === undefined ? null : botTemplate(templateId)
  if (templateId !== undefined && !template) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--template is one of: ${BOT_TEMPLATES.map((entry) => entry.id).join(', ')}`
    )
  }
  const purpose = getOptionalStringFlag(flags, 'purpose') ?? template?.line
  if (!purpose) {
    throw new RuntimeClientError(
      'invalid_argument',
      `${forOffer ? '--offer' : 'bot create'} needs --purpose: what the bot is for, in one sentence.`
    )
  }
  const field = (name: 'watches' | 'does' | 'reports') =>
    getOptionalStringFlag(flags, name) ?? template?.[name]
  const worktreeSelectors = getRepeatedStringFlag(flags, 'worktree')
  if (forOffer && on !== undefined && worktreeSelectors.length > 0) {
    throw new RuntimeClientError('invalid_argument', '--on cannot be combined with --worktree.')
  }
  const worktrees = await handedWorkspacesOf(client, worktreeSelectors)
  const watches = field('watches')
  const does = field('does')
  const reports = field('reports')
  return {
    name:
      getOptionalStringFlag(flags, 'name') ??
      template?.name ??
      getRequiredStringFlag(flags, 'name'),
    purpose,
    ...(watches ? { watches } : {}),
    ...(does ? { does } : {}),
    ...(reports ? { reports } : {}),
    ...(template ? { templateId: template.id } : {}),
    ...(worktrees.length ? { worktrees } : {}),
    ...(agent ? { agent } : {}),
    ...(launch ? { launch } : {}),
    ...(on !== undefined ? { on } : {})
  }
}

async function offer(context: Parameters<CommandHandler>[0]): Promise<void> {
  const callerSessionId = readInjectedAgentSessionId()
  if (!callerSessionId) {
    throw new RuntimeClientError('invalid_argument', "Run this from a bot's chat.")
  }
  const result = await createOffer(context.client, {
    callerSessionId,
    ...(await proposalOf(context, true))
  })
  printResult(result, context.json, (value) => value.message)
}

const MadeBot = z.object({ bot: z.object({ name: z.string() }) })

/** The name the host gave the new bot (a taken name gets a number). */
function madeName(result: unknown): string | undefined {
  const made = MadeBot.safeParse(result)
  return made.success ? made.data.bot.name : undefined
}

/** BAD-1505: the owner's deputy creates the bot at once; the host refuses anyone else. */
async function deputyCreate(context: Parameters<CommandHandler>[0]): Promise<void> {
  const { name, purpose, watches, does, reports, templateId, worktrees, agent, on } =
    await proposalOf(context, false)
  const reply = await callForkDeputyAct(
    context.client,
    'bots.create',
    {
      name,
      ...(agent ? { agent } : {}),
      seed: {
        purpose,
        ...(watches ? { watches } : {}),
        ...(does ? { does } : {}),
        ...(reports ? { reports } : {}),
        ...(templateId ? { templateId } : {})
      },
      ...(worktrees ? { handOff: worktrees } : {})
    },
    on
  )
  printResult(
    reply,
    context.json,
    (value) =>
      `Created bot ${madeName(value.result) ?? name}${on ? ` on ${on}` : ''}, as your owner's deputy.`
  )
}

export const BOT_CREATE_HANDLERS: Record<string, CommandHandler> = {
  'bot create': async (context) => {
    // Only the owner creates a bot, in Orca; from the CLI a bot proposes one, except the owner's
    // deputy (BAD-1505), whose host checks the grant.
    await (context.flags.has('offer') ? offer(context) : deputyCreate(context))
  }
}
