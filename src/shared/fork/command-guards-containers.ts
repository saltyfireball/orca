// Command guards (FORK.md, BAD-1723): docker, podman and nerdctl `run` and `create` with a host bind
// mount. A container's paths are its own, so a container with no host folder in it runs elsewhere
// and is read as before (`docker run alpine rm -rf /data` passes). A bind mount (`-v HOST:GUEST`,
// `--volume`, `--mount type=bind`, `--volumes-from`, podman's `--rootfs`) shows the container a
// host folder, so the command it runs is read, with each guest path a delete names taken back to
// the host folder it reaches (the delete rule in command-guards-rules.ts). As with BAD-1674's bwrap
// and proot, an option the guard does not know is unread when the line binds a host folder.

import { posix } from 'node:path'
import type { RunnerRead } from './command-guards-runners'
import { readWrapperOptions, type WrapperOptions } from './command-guards-wrapper-options'
import { baseName } from './command-guards-words'

/** A host folder the container sees at `guest`; `host` is the word as written (null: unknown). */
export type ContainerMount = { host: string | null; guest: string }
/** What a container runner reads: its host mounts and the working directory inside it. */
export type ContainerRead = { mounts: ContainerMount[]; workdir: string | null }

const list = (text: string): string => text.replace(/\s+/g, ' ').trim()

// `run` and `create` options of docker, podman and nerdctl, by whether they take a value.
const RUN_OPTIONS: WrapperOptions = {
  flags: 'dtiPq',
  values: 'acehlmpuvw',
  long: list(`
    detach interactive tty rm init privileged publish-all read-only oom-kill-disable
    no-healthcheck disable-content-trust quiet help sig-proxy use-api-socket replace rmi env-host
    no-hosts unsetenv-all passwd http-proxy read-only-tmpfs tls-verify rootfs insecure-registry`),
  longValues: list(`
    attach add-host annotation blkio-weight blkio-weight-device cap-add cap-drop cgroup-parent
    cgroupns cidfile cpu-period cpu-quota cpu-rt-period cpu-rt-runtime cpu-shares cpus
    cpuset-cpus cpuset-mems cpu-count cpu-percent device device-cgroup-rule device-read-bps
    device-read-iops device-write-bps device-write-iops dns dns-opt dns-option dns-search
    domainname entrypoint env env-file expose gpus group-add health-cmd health-interval
    health-retries health-start-interval health-start-period health-timeout hostname ip ip6 ipc
    isolation kernel-memory label label-file link link-local-ip log-driver log-opt mac-address
    memory memory-reservation memory-swap memory-swappiness mount name network net
    network-alias net-alias oom-score-adj pid pids-limit platform publish pull restart runtime
    security-opt shm-size stop-signal stop-timeout storage-opt sysctl tmpfs ulimit user userns
    uts volume volume-driver volumes-from workdir detach-keys credential-spec io-maxbandwidth
    io-maxiops arch os variant authfile cert-dir chrootdirs conmon-pidfile creds decryption-key
    env-merge gidmap uidmap subuidname subgidname group-entry passwd-entry hostuser image-volume
    init-path pidfile pod pod-id-file preserve-fd preserve-fds rdt-class requires retry
    retry-delay sdnotify seccomp-policy secret timeout tz umask unsetenv personality
    shm-size-systemd systemd cgroups cgroup-conf cosign-key verify`)
}

// Options before the subcommand. `remote` names those that send the container to another machine.
const GLOBAL_OPTIONS: Record<string, WrapperOptions & { remote: RegExp }> = {
  docker: {
    flags: 'Dv',
    values: 'cHl',
    long: 'debug tls tlsverify version help',
    longValues: 'config context host log-level tlscacert tlscert tlskey',
    remote: /^(H|--host)=(tcp|ssh|https?):\/\//
  },
  podman: {
    flags: 'r',
    values: 'c',
    long: 'remote debug help version noout syslog transient-store',
    longValues: list(`
      cgroup-manager conmon connection events-backend hooks-dir identity imagestore log-level
      module network-cmd-path network-config-dir out root runroot runtime runtime-flag ssh
      storage-driver storage-opt tmpdir url volumepath cdi-spec-dir db-backend`),
    remote: /^(r|--remote|c|--connection|--url)=/
  },
  nerdctl: {
    values: 'aHn',
    long: 'debug debug-full insecure-registry experimental kube-hide-dupe help version',
    longValues: list(`
      address host namespace snapshotter storage-driver cni-path cni-netconfpath data-root
      cgroup-manager host-gateway-ip hosts-dir bridge-ip`),
    remote: /(?!)/
  }
}

const RUNS = new Set(['run', 'create'])
// A word that may bind a host folder: read the line even when an option is not known.
const BINDS = /^(-[a-zA-Z]*v|--(volume|mount|volumes-from|rootfs)(=|$))/

const unchanged = (words: string[]): RunnerRead => ({ words, stdinArgs: false })

/** A host path as written: a named volume (`cache:/d`) or an anonymous one (`/d`) is not one. */
const hostWord = (word: string): boolean => /^[/.~$]/.test(word) || word.includes('/')

/** `-v HOST:GUEST[:OPTIONS]`: the host mount it names, or null for a volume. */
function volumeMount(spec: string): ContainerMount | null {
  const parts = spec.split(':')
  if (parts.length < 2 || !hostWord(parts[0])) {
    return null
  }
  return { host: parts[0], guest: parts[1] }
}

/** `--mount type=bind,source=HOST,target=GUEST`: a bind (or podman's glob) is a host mount. */
function mountOption(spec: string): ContainerMount | null {
  const fields = new Map<string, string>()
  for (const field of spec.split(',')) {
    const eq = field.indexOf('=')
    fields.set(eq === -1 ? field : field.slice(0, eq), eq === -1 ? '' : field.slice(eq + 1))
  }
  const type = fields.get('type') ?? 'volume'
  if (type !== 'bind' && type !== 'glob') {
    return null
  }
  const host = fields.get('source') ?? fields.get('src') ?? null
  const guest = fields.get('target') ?? fields.get('destination') ?? fields.get('dst')
  return { host: host && type === 'bind' ? host : null, guest: guest ?? '/' }
}

/** docker, podman or nerdctl: `[GLOBAL] [container] run|create [OPTIONS] IMAGE [COMMAND]`. */
function container(words: string[]): RunnerRead {
  const tool = baseName(words[0])
  const global = readWrapperOptions(words, GLOBAL_OPTIONS[tool] ?? GLOBAL_OPTIONS.docker)
  const bindsHost = words.some((word) => BINDS.test(word))
  if (!('rest' in global)) {
    return bindsHost && words.some((word) => RUNS.has(word)) ? global : unchanged(words)
  }
  const remote = GLOBAL_OPTIONS[tool]?.remote ?? GLOBAL_OPTIONS.docker.remote
  if (
    global.flags.some((flag) => remote.test(`${flag}=`)) ||
    global.values.some(([key, value]) => remote.test(`${key}=${value}`))
  ) {
    return unchanged(words)
  }
  const sub = global.rest[0] === 'container' ? global.rest.slice(1) : global.rest
  if (!RUNS.has(sub[0] ?? '')) {
    return unchanged(words)
  }
  const read = readWrapperOptions([tool, ...sub.slice(1)], RUN_OPTIONS)
  if (!('rest' in read)) {
    return bindsHost ? read : unchanged(words)
  }
  const mounts: ContainerMount[] = []
  let workdir: string | null = null
  let entrypoint: string | null = null
  for (const [key, value] of read.values) {
    const mount =
      key === 'v' || key === '--volume'
        ? volumeMount(value)
        : key === '--mount'
          ? mountOption(value)
          : key === '--volumes-from'
            ? { host: null, guest: '/' }
            : null
    if (mount) {
      mounts.push({ ...mount, guest: posix.normalize(mount.guest) })
    }
    if (key === 'w' || key === '--workdir') {
      workdir = value.startsWith('/') ? posix.normalize(value) : null
    }
    entrypoint = key === '--entrypoint' ? value : entrypoint
  }
  const [image, ...args] = read.rest
  if (read.flags.includes('--rootfs') && image !== undefined) {
    // podman --rootfs: the image word is a host folder, the container's root.
    mounts.push({ host: image, guest: '/' })
  }
  const command = entrypoint ? [entrypoint, ...args] : args
  if (mounts.length === 0 || command.length === 0) {
    return unchanged(words)
  }
  return { words: command, stdinArgs: false, container: { mounts, workdir } }
}

export const CONTAINER_RUNNERS: Record<string, (words: string[]) => RunnerRead> = {
  docker: container,
  podman: container,
  nerdctl: container
}

const inside = (path: string, root: string): boolean => {
  const relative = posix.relative(root, path)
  return relative === '' || (relative !== '..' && !relative.startsWith('../'))
}

/**
 * The host folders a delete of the container path `guest` reaches: the mount that holds it, with
 * the part below the mount, and each mount below it (`rm -rf /` inside empties every mount). []
 * when it reaches only the container's own files.
 */
function mountsReached(
  guest: string,
  mounts: readonly ContainerMount[]
): { mount: ContainerMount; below: string }[] {
  const holders = mounts.filter((mount) => inside(guest, mount.guest))
  const holder = holders.sort((a, b) => b.guest.length - a.guest.length)[0]
  const reached = holder ? [{ mount: holder, below: posix.relative(holder.guest, guest) }] : []
  for (const mount of mounts) {
    if (mount !== holder && inside(mount.guest, guest)) {
      reached.push({ mount, below: '' })
    }
  }
  return reached
}

/**
 * The host paths a delete of `target` reaches from inside a container: the path in each host
 * folder it reaches, null where that is unknown (a variable, the container's home or working
 * directory, a host word the reader cannot place). [] when it reaches only the container's files.
 * `hostPath` places a host word as the delete rule does.
 */
export function containerTargets(
  target: string,
  cwd: string | null,
  container: { mounts: readonly ContainerMount[]; hostCwd: string | null },
  api: typeof posix,
  hostPath: (word: string, cwd: string | null) => string | null
): (string | null)[] {
  const guest =
    /[$`]/.test(target) || target.startsWith('~')
      ? null
      : posix.isAbsolute(target)
        ? posix.normalize(target)
        : cwd === null
          ? null
          : posix.join(cwd, target)
  if (guest === null) {
    return [null]
  }
  return mountsReached(guest, container.mounts).map(({ mount, below }) => {
    const host = mount.host === null ? null : hostPath(mount.host, container.hostCwd)
    return host === null ? null : api.normalize(api.join(host, below))
  })
}
