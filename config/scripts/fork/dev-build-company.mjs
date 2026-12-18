// BAD-1950: a dev build carries who makes Blackfish (BLACKFISH_COMPANY_NAME, "Blackfish by <name>" in
// About and Settings) as fork-sync's release does: the lane's env when it names one, else the secret
// of that name (`secret get`, on hosts that have the helper). {} when neither does: no maker line.
import { spawnSync } from 'node:child_process'

function readCompanySecret() {
  const read = spawnSync('secret', ['get', 'BLACKFISH_COMPANY_NAME'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  })
  return read.status === 0 && !read.error ? read.stdout : null
}

export function devCompanyNameEnv(env = process.env, readSecret = readCompanySecret) {
  const named = env.BLACKFISH_COMPANY_NAME?.trim() || readSecret()?.trim()
  return named ? { BLACKFISH_COMPANY_NAME: named } : {}
}
