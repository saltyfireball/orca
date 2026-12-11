// BAD-1723: docker, podman and nerdctl with a host bind mount. Each refusal row was allowed before
// the fix; a container with no host folder in it still runs elsewhere.
import { describe, expect, it } from 'vitest'
import { evaluateCommandGuard, type CommandGuardContext } from './command-guards-rules'

const ctx: CommandGuardContext = {
  workspaceRoot: '/work/repo-a',
  home: '/home/dev',
  deleteRoots: ['/tmp'],
  protectedBranches: [],
  gitState: () => ({ current: 'main', defaultBranch: 'main' }),
  off: new Set()
}

function rule(command: string): string {
  const verdict = evaluateCommandGuard(command, ctx)
  return verdict.allowed ? 'allow' : verdict.rule
}

describe('container bind mounts (BAD-1723)', () => {
  it.each([
    ['docker run --rm -v /opt/data:/d alpine rm -rf /d'],
    ['docker run --rm -v /opt/data:/d alpine rm -rf /d/x'],
    ['docker run --rm --volume /opt/data:/d alpine rm -rf /d'],
    ['docker run --rm --volume=/opt/data:/d:rw alpine rm -rf /d'],
    ['docker run -itv /opt/data:/d alpine rm -rf /d'],
    ['docker run --mount type=bind,source=/opt/data,target=/d alpine rm -rf /d'],
    ['docker run --mount=type=bind,src=/opt/data,dst=/d,readonly=false alpine rm -rf /d'],
    ['podman run --mount type=bind,src=/opt/data,destination=/d alpine sh -c "rm -rf /d"'],
    ['nerdctl run -v $HOME/probe:/p alpine rm -rf /p/x'],
    ['nerdctl run -v ~/probe:/p alpine rm -rf /p/x'],
    ['docker run -v /opt/data:/d alpine rm -rf /'],
    ['docker run -v /opt/data:/d alpine find / -delete'],
    ['docker run -v /opt/data:/d -w /d alpine rm -rf x'],
    ['docker run -v /opt:/o -v /work/repo-a:/o/repo alpine rm -rf /o/data'],
    ['docker run -v ..:/up alpine rm -rf /up/x'],
    ['docker container run -v /opt/data:/d alpine rm -rf /d'],
    ['docker create -v /opt/data:/d alpine rm -rf /d'],
    ['docker --log-level debug run -v /opt/data:/d alpine rm -rf /d'],
    ['sudo docker run -v /opt/data:/d alpine rm -rf /d'],
    ['docker run --entrypoint rm -v /opt/data:/d alpine -rf /d'],
    ['docker run -v /opt/data:/d alpine sudo rm -rf /d'],
    ["docker run -v /opt/data:/d alpine sh -c 'cd /d && rm -rf x'"],
    ['docker run -v /opt/data:/d alpine sh -c "cd && rm -rf x"'],
    ['podman run --rootfs /srv/root rm -rf /x'],
    ['docker run --volumes-from box alpine rm -rf /data'],
    ['docker run -v $DATA:/d alpine rm -rf /d'],
    ['D=/opt/data; docker run -v $D:/d alpine rm -rf /d'],
    ['docker run -v /opt/data:/d alpine rm -rf $HOME/x'],
    ['docker run -v /opt/data:/d alpine rm -rf x'],
    ["docker run -i -v /opt/data:/d alpine sh <<'EOF'\nrm -rf /d\nEOF"]
  ])('%s is refused as a delete', (command) => {
    expect(rule(command)).toBe('delete-outside-workspace')
  })

  it.each([
    ['docker run --frobnicate -v /opt/data:/d alpine rm -rf /d'],
    ['docker --frobnicate run -v /opt/data:/d alpine rm -rf /d'],
    ['docker run -v /:/h alpine docker run -v /h/opt:/o alpine rm -rf /o']
  ])('%s, a form the reader does not read, is unread and refused', (command) => {
    expect(rule(command)).toBe('unreadable-command')
  })

  it.each([
    // No host folder in the container: it runs elsewhere, as before.
    ['docker run --rm alpine rm -rf /data'],
    ['docker run -v cache:/d alpine rm -rf /d'],
    ['docker run -v /d alpine rm -rf /d'],
    ['docker run --mount type=volume,src=cache,dst=/d alpine rm -rf /d'],
    ['docker run --tmpfs /d alpine rm -rf /d'],
    ['docker exec box rm -rf /data'],
    ['podman run --rm alpine sh -c "rm -rf /"'],
    // A host folder, but the delete stays in the container or in the workspace.
    ['docker run -v /opt/data:/d alpine rm -rf /var/cache/x'],
    ['docker run -v /opt/data:/d alpine ls /d'],
    ['docker run -v /work/repo-a:/src -w /src node rm -rf build'],
    ['docker run -v $PWD:/app -w /app node rm -rf node_modules'],
    ['docker run -v .:/app node rm -rf /app/dist'],
    ['docker run -v /tmp/scratch:/s alpine rm -rf /s'],
    ['docker run -v /opt/data:/d alpine'],
    ['docker run -v /opt:/o -v /work/repo-a:/o/repo alpine rm -rf /o/repo/build'],
    ["docker run -v /work/repo-a:/src alpine sh -c 'cd /src && rm -rf build'"],
    // Another machine's daemon: its paths are not this machine's.
    ['docker -H ssh://build-box run -v /opt/data:/d alpine rm -rf /d'],
    ['podman --remote run -v /opt/data:/d alpine rm -rf /d'],
    ['docker ps -a'],
    ['docker build -t app .']
  ])('%s is allowed', (command) => {
    expect(rule(command)).toBe('allow')
  })

  it('names the host folder the container would delete', () => {
    const verdict = evaluateCommandGuard('docker run -v /opt/data:/d alpine rm -rf /d/x', ctx)
    expect(verdict.allowed ? null : verdict.reason).toBe(
      'rm would delete /opt/data/x (bind-mounted into a container as /d/x), which is outside the workspace /work/repo-a.'
    )
  })
})
