#!/usr/bin/env node
// Fork (BAD-1943): the update feed of a Windows build. electron-builder writes latest.yml (x64) or
// latest-arm64.yml; the app reads stable.yml / stable-arm64.yml from the fork's releases
// (getGenericUpdateFeedOptions), and upstream's release ships both with the same bytes. This writes
// the stable copy, checks the manifest names this build's installer with its size and sha512, and
// then reads the feed the way the installed app does: electron-updater's own GenericProvider, with
// the channel the app passes, over HTTP. Run on a dist folder (served on 127.0.0.1) or on a
// published release's download URL.
//
//   node config/scripts/fork/windows-update-feed.mjs stage <dist dir> <version> <x64|arm64>
//   node config/scripts/fork/windows-update-feed.mjs read <feed url> <version> <x64|arm64>
import { createHash } from 'node:crypto'
import { copyFileSync, createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { createRequire } from 'node:module'
import { basename, join, resolve } from 'node:path'

const require = createRequire(import.meta.url)

/** What electron-builder writes for each arch, and the name the app reads (release-channel.ts). */
export function windowsFeedNames(arch) {
  if (arch === 'x64') {
    return { built: 'latest.yml', read: 'stable.yml', channel: 'stable' }
  }
  if (arch === 'arm64') {
    return { built: 'latest-arm64.yml', read: 'stable-arm64.yml', channel: 'stable-arm64' }
  }
  throw new Error(`Unknown Windows arch "${arch}"; expected x64 or arm64`)
}

/** The installer the manifest names, checked against the version and the arch's name. */
export function checkManifest(info, { version, arch }) {
  const problems = []
  if (info.version !== version) {
    problems.push(`version is ${info.version}, expected ${version}`)
  }
  const files = Array.isArray(info.files) ? info.files : []
  if (files.length !== 1) {
    problems.push(`names ${files.length} files, expected the one installer`)
  }
  const want =
    arch === 'arm64' ? 'blackfish-windows-setup-arm64.exe' : 'blackfish-windows-setup.exe'
  const file = files[0]
  if (file && file.url !== want) {
    problems.push(`names ${file.url}, expected ${want}`)
  }
  if (file && !(typeof file.sha512 === 'string' && file.sha512.length > 0 && file.size > 0)) {
    problems.push('has no sha512 or size for the installer')
  }
  if (info.path !== undefined && info.path !== want) {
    problems.push(`path is ${info.path}, expected ${want}`)
  }
  return { installer: want, problems }
}

function sha512(path) {
  return new Promise((done, fail) => {
    const hash = createHash('sha512')
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', fail)
      .on('end', () => done(hash.digest('base64')))
  })
}

function updaterParts() {
  const updaterDir = require.resolve('electron-updater/package.json', {
    paths: [process.cwd()]
  })
  const fromUpdater = (id) => require(require.resolve(id, { paths: [updaterDir] }))
  return {
    GenericProvider: fromUpdater('electron-updater/out/providers/GenericProvider').GenericProvider,
    HttpExecutor: fromUpdater('builder-util-runtime').HttpExecutor
  }
}

/** electron-updater's GenericProvider with the app's options, as NsisUpdater builds it. */
export async function readFeedLikeTheApp(feedUrl, channel) {
  const { GenericProvider, HttpExecutor } = updaterParts()
  class NodeExecutor extends HttpExecutor {
    createRequest(options, callback) {
      return (options.protocol === 'http:' ? http : https).request(options, callback)
    }
  }
  const provider = new GenericProvider(
    { provider: 'generic', url: feedUrl, channel, useMultipleRangeRequest: false },
    { channel: null, isAddNoCacheQuery: false },
    { isUseMultipleRangeRequest: false, platform: 'win32', executor: new NodeExecutor() }
  )
  const info = await provider.getLatestVersion()
  const resolved = provider.resolveFiles(info)
  return { info, urls: resolved.map((entry) => entry.url.href) }
}

function serve(dir) {
  const server = http.createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname.slice(1))
    const path = join(dir, basename(name))
    if (name !== basename(name) || !existsSync(path)) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { 'content-length': statSync(path).size })
    createReadStream(path).pipe(response)
  })
  return new Promise((done) => {
    server.listen(0, '127.0.0.1', () => done(server))
  })
}

async function readAndCheck(feedUrl, version, arch) {
  const names = windowsFeedNames(arch)
  const { info, urls } = await readFeedLikeTheApp(feedUrl, names.channel)
  const { installer, problems } = checkManifest(info, { version, arch })
  const wanted = `${feedUrl.replace(/\/$/, '')}/${installer}`
  if (urls[0] !== wanted) {
    problems.push(`resolves the installer to ${urls[0]}, expected ${wanted}`)
  }
  if (problems.length > 0) {
    throw new Error(`${names.read} at ${feedUrl}: ${problems.join('; ')}`)
  }
  console.log(`electron-updater read ${names.read}: version ${info.version}, installer ${urls[0]}`)
  return info
}

async function stage(dir, version, arch) {
  const names = windowsFeedNames(arch)
  const built = join(dir, names.built)
  const { parse } = require('yaml')
  const info = parse(readFileSync(built, 'utf8'))
  const { installer, problems } = checkManifest(info, { version, arch })
  const installerPath = join(dir, installer)
  if (!existsSync(installerPath)) {
    problems.push(`${installer} is not in ${dir}`)
  } else {
    if (statSync(installerPath).size !== info.files[0].size) {
      problems.push(`${installer} size differs from the manifest`)
    }
    if ((await sha512(installerPath)) !== info.files[0].sha512) {
      problems.push(`${installer} sha512 differs from the manifest`)
    }
  }
  if (problems.length > 0) {
    throw new Error(`${names.built}: ${problems.join('; ')}`)
  }
  copyFileSync(built, join(dir, names.read))
  console.log(`Wrote ${names.read} beside ${names.built}`)
  const server = await serve(dir)
  try {
    await readAndCheck(`http://127.0.0.1:${server.address().port}/`, version, arch)
  } finally {
    server.close()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const [command, target, version, arch] = process.argv.slice(2)
  const run =
    command === 'stage'
      ? () => stage(resolve(target), version, arch)
      : command === 'read'
        ? () => readAndCheck(target, version, arch)
        : null
  if (!run || !target || !version || !arch) {
    console.error(
      'usage: windows-update-feed.mjs stage <dist> <version> <arch> | read <url> <version> <arch>'
    )
    process.exit(2)
  }
  run().catch((error) => {
    console.error(`::error::${error.message}`)
    process.exit(1)
  })
}
