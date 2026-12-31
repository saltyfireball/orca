// BAD-2335 (FORK.md "A taken port does not stop an always-on server"): the ports the installed
// `orca serve` services of other data folders are set to. Read from their units, not from who
// listens, so a port stays theirs while the service restarts. Keep electron out: orcad loads it.
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isSameUserDataPathAsync } from '#shared/remote-runtime/serve-supervisor/serve-user-data-path'
import {
  listForkServeServices,
  parseLaunchAgent,
  parseSystemdUnit,
  type ForkServeService
} from '../server-update/server-update-install'

/** The unit, then its drop-ins: systemd takes a later ExecStart over an earlier one. */
async function unitText({ manager, unitPath }: ForkServeService): Promise<string> {
  const text = await readFile(unitPath, 'utf8')
  if (manager === 'launchd') {
    return text
  }
  const dir = `${unitPath}.d`
  const files = (await readdir(dir).catch(() => [])).filter((file) => file.endsWith('.conf')).sort()
  const dropIns = await Promise.all(
    files.map((file) => readFile(join(dir, file), 'utf8').catch(() => ''))
  )
  return [text, ...dropIns].join('\n')
}

function portOf(args: readonly string[]): number | null {
  const serve = args.slice(args.lastIndexOf('serve') + 1)
  const at = serve.indexOf('--port')
  const raw = at !== -1 ? serve[at + 1] : serve.find((arg) => arg.startsWith('--port='))?.slice(7)
  const port = Number(raw)
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null
}

export async function forkServeServicePorts(options: {
  userDataPath: string
  /** What a service with no --port asks for; null leaves those out. */
  defaultPort: number | null
}): Promise<ReadonlySet<number>> {
  const ports = new Set<number>()
  const { platform, env } = process
  if (platform !== 'darwin' && platform !== 'linux') {
    return ports
  }
  const services = await listForkServeServices({
    platform,
    homeDir: homedir(),
    configHome: env.XDG_CONFIG_HOME
  })
  for (const service of services) {
    const text = await unitText(service).catch(() => null)
    const command =
      text === null
        ? null
        : service.manager === 'launchd'
          ? parseLaunchAgent(text)
          : parseSystemdUnit(service.name, text)
    const folder = command?.env.ORCA_USER_DATA_PATH
    if (!command || !folder || (await isSameUserDataPathAsync(folder, options.userDataPath))) {
      continue
    }
    const port = portOf(command.args) ?? options.defaultPort
    if (port !== null) {
      ports.add(port)
    }
  }
  return ports
}
