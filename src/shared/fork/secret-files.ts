// BAD-2204 (FORK.md "Secret files stay out of generated texts"): the one list of file names whose
// contents Orca does not put in a prompt it builds from a diff. The names themselves are still sent.

const TEMPLATE_WORDS = 'example|sample|template|tmpl|dist|defaults?'
/** Made to be shared: `.env.example`, `credentials.json.sample`, `example.env`. */
const TEMPLATE = new RegExp(`[._-](${TEMPLATE_WORDS})$|^(${TEMPLATE_WORDS})[._-]`, 'i')
const DATA = '(json|ya?ml|toml|ini|cfg|conf|xml|csv|txt|env|properties)'

const SECRET_NAMES: readonly RegExp[] = [
  /^\.env/i,
  /\.env$/i,
  /\.(pem|key|p8|p12|pfx|ppk|jks|keystore|kdbx|keychain-db)$/i,
  // ssh's own key names with any ending but .pub, and a name of one's own (`id_work`) with none.
  /^id_(rsa|dsa|ecdsa|ed25519|xmss)([_-]sk)?(\.(?!pub$).*)?$/i,
  /^id_[^.]+$/i,
  new RegExp(`^[\\w.-]*credentials(\\.${DATA})?$`, 'i'),
  new RegExp(`^\\.?secrets?\\.${DATA}$`, 'i'),
  /^(client_secret|service[-_]?account).*\.json$/i,
  /^([._]netrc|\.pgpass|\.pypirc|\.htpasswd)$/i
]

/** Whether a file of this name is likely to hold a secret. */
export function isForkSecretFile(path: string): boolean {
  const name = path.split(/[\\/]/).pop() ?? ''
  return !TEMPLATE.test(name) && SECRET_NAMES.some((pattern) => pattern.test(name))
}

export const FORK_SECRET_FILE_LEFT_OUT = '(contents left out: this file may hold secrets)'

/** A path as git prints it: quoted when it holds odd characters. */
const unquoted = (path: string): string => path.trim().replace(/^"|"$/g, '')

/** The names one file's section of a patch gives, from the lines before its first hunk. */
function sectionNames(section: string): string[] {
  const names: string[] = []
  for (const line of section.split('\n')) {
    if (line.startsWith('@@') || line === 'GIT binary patch') {
      break
    }
    const header = /^diff --(?:git|cc|combined) (.*)$/.exec(line)?.[1].trim()
    if (header) {
      // `a/NAME b/NAME`: the same name twice, unless it is a rename, which has lines of its own.
      const half = (header.length - 1) / 2
      names.push(header, ...(Number.isInteger(half) ? [header.slice(0, half)] : []))
      continue
    }
    const named = /^(?:(?:rename|copy) (?:from|to)|---|\+\+\+) (.+)$/.exec(line)?.[1]
    if (named) {
      names.push(named)
    }
  }
  return names.map(unquoted)
}

/** The files `git diff --name-status` lists that may hold secrets, both names of a rename. */
function secretFilesIn(nameStatus: string): string[] {
  const paths = nameStatus.split('\n').flatMap((line) => line.split('\t').slice(1).map(unquoted))
  return [...new Set(paths.filter(isForkSecretFile))]
}

/** A patch without the contents of secret files, and the names of those files for the person. */
export function forkWithholdSecretFiles(
  patch: string,
  nameStatus: string
): { patch: string; withheldSecretFiles?: string[] } {
  const files = secretFilesIn(nameStatus)
  const kept = patch
    .split(/^(?=diff --(?:git|cc|combined) )/m)
    .map((section) =>
      sectionNames(section).some(isForkSecretFile)
        ? `${section.split('\n', 1)[0]}\n${FORK_SECRET_FILE_LEFT_OUT}\n`
        : section
    )
    .join('')
  return { patch: kept, ...(files.length > 0 ? { withheldSecretFiles: files } : {}) }
}

const MAX_NAMED = 5

/** `.env, deploy.pem +3`: a few names for a notice. */
export function forkNamedSecretFiles(files: readonly string[]): string {
  const more = files.length - MAX_NAMED
  return `${files.slice(0, MAX_NAMED).join(', ')}${more > 0 ? ` +${more}` : ''}`
}

const seen = new Map<string, string>()

/**
 * Whether this client shows these files for the workspace for the first time. A one-click flow that
 * would use the text at once stops then, and goes on when the person starts it again. A text with
 * no such file starts over, so one staged again later stops again.
 */
export function forkFirstLookAtSecretFiles(workspace: string, files: readonly string[]): boolean {
  if (files.length === 0) {
    seen.delete(workspace)
    return false
  }
  const list = JSON.stringify(files)
  if (seen.get(workspace) === list) {
    return false
  }
  seen.set(workspace, list)
  return true
}
