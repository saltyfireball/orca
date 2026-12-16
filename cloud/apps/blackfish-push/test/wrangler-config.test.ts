// The checked-in wrangler.jsonc follows the Blackfish conventions (no host, workers.dev off), and
// the deploy (`pnpm run deploy`, the worker kit's deploy.ts) gives the production Worker its routes
// and the vars it needs from the domain alone.
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkBlackfishWranglerConfig, parseJsonc } from '@blackfish-cloud/worker-kit'
import { parseDeployArgs, prepareBlackfishDeploy } from '@blackfish-cloud/worker-kit/deploy'

const DIR = join(import.meta.dirname, '..')
const DOMAIN = 'blackfish.example'

describe('blackfish-push wrangler config', () => {
  it('follows the Blackfish conventions', () => {
    const config = parseJsonc(readFileSync(join(DIR, 'wrangler.jsonc'), 'utf8'))
    expect(checkBlackfishWranglerConfig(config, 'push')).toEqual([])
  })

  it('deploys with its routes and every var it needs, from the domain', () => {
    const script = JSON.parse(readFileSync(join(DIR, 'package.json'), 'utf8')).scripts.deploy as string
    const args = script.split(' ').slice(2)
    const plan = prepareBlackfishDeploy({ dir: DIR, domain: DOMAIN, ...parseDeployArgs(args), dryRun: true })
    try {
      const production = JSON.parse(readFileSync(plan.configPath, 'utf8')).env.production
      expect(production.routes).toEqual([{ pattern: `push.${DOMAIN}`, custom_domain: true }])
      expect(production.vars).toEqual({ PUBLIC_URL: `https://push.${DOMAIN}`, APNS_TOPIC: 'example.blackfish.blackfish' })
    } finally {
      rmSync(plan.configPath, { force: true })
    }
  })
})
