// BAD-896: the fork's release build sets ORCA_FORK_STABLY_CLOUD_DEFAULT=on, so released builds
// keep upstream's cloud services (phone relay, push) on until the setting says otherwise. A build
// that leaves it unset is off. Losing the line from the workflow would silently ship builds with
// the services off.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '..', '..', '..')
const read = (file) => readFileSync(path.join(root, file), 'utf8')
const NAME = 'ORCA_FORK_STABLY_CLOUD_DEFAULT'

describe('fork release build cloud default', () => {
  const workflow = read('.github/workflows/fork-sync.yml')

  it('sets the default on for every job, in the workflow-level env', () => {
    const top = workflow.slice(workflow.indexOf('\nenv:\n'), workflow.indexOf('\njobs:\n'))
    expect(top).toMatch(new RegExp(`^  ${NAME}: ['"]?on['"]?\\s*$`, 'm'))
  })

  it('no job turns it off again', () => {
    expect(workflow.match(new RegExp(NAME, 'g'))).toHaveLength(1)
    const jobs = workflow.slice(workflow.indexOf('\njobs:\n'))
    expect(jobs).not.toContain(NAME)
  })

  it('the Linux server ships the template built under that env, not one built by the called workflow', () => {
    expect(workflow).toMatch(/template_artifact: orcad-template-fork/)
  })

  it('the build reads the same name and only the value on turns it on', () => {
    // electron.vite.config.ts folds the fork's build defines in from fork-build-defines.ts (BAD-1766).
    expect(read('electron.vite.config.ts')).toContain('withForkBuildDefines(darkBuildDefines())')
    expect(read('config/build-plugins/fork-build-defines.ts')).toContain(`env.${NAME} === 'on'`)
  })
})

// BAD-1887: released builds carry Blackfish Cloud's domain from a repository secret, never a literal.
describe('fork release build Blackfish domain', () => {
  it('reads BLACKFISH_CLOUD_DOMAIN from the repository secret in the workflow-level env', () => {
    const workflow = read('.github/workflows/fork-sync.yml')
    const top = workflow.slice(workflow.indexOf('\nenv:\n'), workflow.indexOf('\njobs:\n'))
    expect(top).toMatch(
      /^ {2}BLACKFISH_CLOUD_DOMAIN: \$\{\{ secrets\.BLACKFISH_CLOUD_DOMAIN \}\}\s*$/m
    )
    expect(workflow.match(/BLACKFISH_CLOUD_DOMAIN:/g)).toHaveLength(1)
    expect(read('config/build-plugins/fork-build-defines.ts')).toContain(
      'env.BLACKFISH_CLOUD_DOMAIN'
    )
  })
})

// BAD-1956: release builds that carry the domain start new installs on Blackfish Cloud. The
// expression is empty without the secret, so such a build keeps the switch's default (orca).
describe('fork release build cloud provider default', () => {
  const LINE =
    /^ {2}ORCA_FORK_CLOUD_PROVIDER_DEFAULT: \$\{\{ secrets\.BLACKFISH_CLOUD_DOMAIN != '' && 'blackfish' \|\| '' \}\}\s*$/m
  it.each(['.github/workflows/fork-sync.yml', '.github/workflows/fork-windows-build.yml'])(
    '%s names blackfish in the workflow-level env when the domain secret is set',
    (file) => {
      const workflow = read(file)
      const top = workflow.slice(workflow.indexOf('\nenv:\n'), workflow.indexOf('\njobs:\n'))
      expect(top).toMatch(LINE)
      expect(workflow.match(/ORCA_FORK_CLOUD_PROVIDER_DEFAULT:/g)).toHaveLength(1)
    }
  )
})

// BAD-1950, BAD-1953: the maker's name and website come from repository secrets in both release
// workflows' top-level env, never a literal.
describe('fork release build maker', () => {
  it.each(['fork-sync.yml', 'fork-windows-build.yml'])('%s reads both maker secrets', (file) => {
    const workflow = read(`.github/workflows/${file}`)
    const top = workflow.slice(workflow.indexOf('\nenv:\n'), workflow.indexOf('\njobs:\n'))
    for (const name of ['BLACKFISH_COMPANY_NAME', 'BLACKFISH_COMPANY_URL']) {
      expect(top).toMatch(new RegExp(`^ {2}${name}: \\$\\{\\{ secrets\\.${name} \\}\\}\\s*$`, 'm'))
    }
  })
})

// BAD-1003: a GitHub release is built only on request, after a dev build was confirmed to work.
describe('fork-sync release gate', () => {
  const workflow = read('.github/workflows/fork-sync.yml')
  const jobs = workflow.slice(workflow.indexOf('\njobs:\n'))

  it('takes a release input that defaults to off', () => {
    expect(workflow).toMatch(/inputs:\n {6}release:\n(?: {8}.*\n)*? {8}default: false\n/)
  })

  it('builds the template, the app and the checks of a release only when asked', () => {
    for (const job of ['orcad-template', 'orcad-template-fork', 'build-mac']) {
      const start = jobs.indexOf(`\n  ${job}:\n`)
      const block = jobs.slice(start, jobs.indexOf('runs-on', start) + 1)
      expect(block, job).toMatch(/inputs\.release &&/)
    }
    const release = (workflow.match(/inputs\.release && steps\.plan/g) ?? []).length
    expect(release).toBeGreaterThanOrEqual(6)
    expect(workflow).not.toMatch(/\|\| steps\.plan\.outputs\.released == 'false'/)
  })
})
