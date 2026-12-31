import {
  createServeNetworkSourceGuard,
  type ServeNetworkSourceOptions
} from './serve-network-source-policy'
import type { WebSocketSourceGuard } from '../transports/websocket/source-admission/ws-network-source-guard'
import {
  clearWsFallbackPort,
  readWsFallbackPort,
  writeWsFallbackPort,
  wsFallbackPortLadder
} from '../transports/websocket/ws-fallback-port-store'
import { WebSocketTransport } from '../transports/websocket/ws-transport'
import { forkNetworkPortNeed } from '../../../fork/network-port/network-port-need'
import { forkServeServicePorts } from '../../../fork/serve-service-ports/serve-service-ports'
import type { ClientAdmission } from './client-admission'
import type { ClientSockets } from './client-sockets'
import type { LiveTransports } from './live-transports'
import type { DeviceRegistry } from './pairing/device-registry'
import type { HostPairingIdentity } from './pairing/host-pairing-identity'
import type { RuntimeMetadataPublication } from './runtime-metadata-publication'
import {
  DEFAULT_WS_PORT,
  formatWsEndpoint,
  WS_BIND_HOST_ALL_INTERFACES,
  WS_BIND_HOST_LOOPBACK
} from './runtime-rpc-pairing-types'

type ServingWebSocket = { transport: WebSocketTransport; endpoint: string }

type WebSocketListenerOptions = {
  enableWebSocket: boolean
  port: number
  preferPinnedPort: boolean
  requirePinnedPort: boolean
  exposeNetworkByDefault: boolean
  pinnedBindHost: string | null
  networkSources: ServeNetworkSourceOptions | null
  webClientRoot: string | undefined
  userDataPath: string
}

/** The address paired clients dial: loopback until something must be reached from the network. */
export class WebSocketListener {
  private sourceGuard: WebSocketSourceGuard | null = null
  // Track actual WS bind host for pairing exposure transitions (STA-2370).
  private boundHost: string | null = null
  // Share one pending rebind across concurrent pairing offers (STA-2370).
  private exposure: Promise<void> | null = null
  // Fork (BAD-2209): the move back to loopback in progress, and the next look at whether to.
  private narrowing: Promise<void> | null = null
  private narrowTimer: ReturnType<typeof setTimeout> | null = null
  private exposureAskedAt = 0
  // Stop fences new exposure and waits pending rebind before taking transport snapshots (STA-2370).
  private stopping = false
  // Rebind swaps transports inside session wiring so captured relay sockets remain attached.
  private detachFromSockets: (() => void) | null = null

  private servicePorts: ReadonlySet<number> = new Set()

  constructor(
    private readonly options: WebSocketListenerOptions,
    private readonly host: {
      identity: Pick<HostPairingIdentity, 'deviceRegistry' | 'e2eeKeypair' | 'botShareDevices'>
      admission: Pick<ClientAdmission, 'guardSources'>
      sockets: Pick<ClientSockets, 'ensureWiring'>
      transports: Pick<LiveTransports, 'findWebSocket' | 'replaceWebSocket' | 'dropWebSocket'>
      metadata: Pick<RuntimeMetadataPublication, 'write'>
    }
  ) {}

  async start(deviceRegistry: DeviceRegistry): Promise<ServingWebSocket> {
    const host = this.initialBindHost()
    const { userDataPath, port, preferPinnedPort, requirePinnedPort } = this.options
    this.sourceGuard = createServeNetworkSourceGuard({
      options: this.options.networkSources,
      bindHost: host,
      userDataPath,
      devices: deviceRegistry.listDevices()
    })
    await this.readServicePorts()
    return this.listen({
      host,
      port,
      preferPinnedPort,
      requirePinnedPort,
      // Persist fallback ports for paired endpoints (STA-1511); explicit zero remains random for E2E.
      ...(port !== 0 ? { fallbackPort: readWsFallbackPort(userDataPath) } : {})
    })
  }

  /** Keeps the port the first listener got, so paired clients find it there after a restart. */
  rememberStartedPort(transport: WebSocketTransport): void {
    const { userDataPath, port } = this.options
    if (port !== 0 && transport.resolvedPort !== port) {
      writeWsFallbackPort(userDataPath, transport.resolvedPort)
    } else if (transport.persistedFallbackFailed) {
      clearWsFallbackPort(userDataPath)
    }
  }

  /** Refuses new exposure; the pending one, if any, still has to settle. */
  fenceExposure(): Promise<void> | null {
    this.stopping = true
    clearTimeout(this.narrowTimer ?? undefined)
    return this.exposure ?? this.narrowing
  }

  forgetSocketAttachment(): void {
    this.detachFromSockets = null
  }

  // Advertise addresses the widened listener will answer, not its current loopback bind.
  get exposureBindHost(): string {
    return this.options.pinnedBindHost ?? WS_BIND_HOST_ALL_INTERFACES
  }

  // The host the listener answers on right now, before any widening; null until it starts.
  get bound(): string | null {
    return this.boundHost
  }

  // LAN opt-in rebinds loopback and disconnects local clients; reuse their already-issued port so all endpoints can reconnect (STA-2370).
  async ensureNetworkExposure(): Promise<void> {
    // A pinned bind is the operator's exposure choice: never widen it; offers advertise only what it answers.
    if (this.options.pinnedBindHost) {
      return
    }
    // Fork (BAD-2209): the caller's offer is not saved yet, so nothing narrows the port before it is.
    this.exposureAskedAt = Date.now()
    await this.narrowing
    if (
      !this.options.enableWebSocket ||
      this.stopping ||
      this.boundHost === WS_BIND_HOST_ALL_INTERFACES
    ) {
      return
    }
    // Coalesce pairing rebinds or competing stop/start races can strand the listener on another port.
    if (!this.exposure) {
      this.exposure = this.widen().finally(() => {
        this.exposure = null
      })
    }
    return this.exposure
  }

  /**
   * Fork (BAD-2209): back to loopback once no paired device or open offer needs the network, unless the
   * owner chose the address. Sockets on this computer stay open.
   */
  narrowWhenUnused(): void {
    clearTimeout(this.narrowTimer ?? undefined)
    this.narrowTimer = null
    if (
      this.options.pinnedBindHost ||
      this.options.exposeNetworkByDefault ||
      this.stopping ||
      this.narrowing ||
      this.boundHost !== WS_BIND_HOST_ALL_INTERFACES
    ) {
      return
    }
    const need = forkNetworkPortNeed(
      this.host.identity.deviceRegistry?.listDevices() ?? [],
      this.exposureAskedAt
    )
    if (need.kind === 'until') {
      this.narrowTimer = setTimeout(() => this.narrowWhenUnused(), need.waitMs)
      this.narrowTimer.unref?.()
    } else if (need.kind === 'none' && !this.exposure) {
      this.narrowing = this.narrow().finally(() => {
        this.narrowing = null
      })
    }
  }

  private async narrow(): Promise<void> {
    const serving = this.host.transports.findWebSocket()
    if (!serving) {
      return
    }
    const { transport, index } = serving
    try {
      await transport.moveListener(WS_BIND_HOST_LOOPBACK)
    } catch (error) {
      if (transport.resolvedHost === null) {
        // Neither address could be opened again; the next pairing or start tries afresh.
        this.boundHost = null
        console.error(
          '[runtime] Lost the WebSocket listener while closing the network port:',
          error
        )
      } else {
        console.error('[runtime] The network port stays open until the next start:', error)
      }
      return
    }
    this.boundHost = WS_BIND_HOST_LOOPBACK
    const endpoint = formatWsEndpoint(WS_BIND_HOST_LOOPBACK, transport.resolvedPort)
    this.host.transports.replaceWebSocket(index, { transport, endpoint })
    try {
      this.host.metadata.write()
    } catch (error) {
      console.error('[runtime] Closed the network port but failed to persist metadata:', error)
    }
  }

  /** Fork (BAD-2335): a port given with --port is the person's choice; any other leaves services theirs. */
  private async readServicePorts(): Promise<void> {
    const { port, requirePinnedPort, networkSources, userDataPath } = this.options
    if (port !== 0 && !requirePinnedPort) {
      this.servicePorts = await forkServeServicePorts({
        userDataPath,
        // Two services with no --port must not both give up the default one.
        defaultPort: networkSources ? null : DEFAULT_WS_PORT
      })
    }
  }

  private async widen(): Promise<void> {
    const serving = this.host.transports.findWebSocket()
    if (!serving) {
      return
    }
    const { transport: current, index } = serving
    const previousPort = current.resolvedPort
    // A service installed since the start has its port from here on.
    await this.readServicePorts()
    let widened: ServingWebSocket
    try {
      // Detach old listener, then reattach new transport to the same wiring so relay state/revocation survive.
      this.detachFromSockets?.()
      await current.stop()
      widened = await this.listen({
        host: WS_BIND_HOST_ALL_INTERFACES,
        port: previousPort,
        preferPinnedPort: true
      })
    } catch (error) {
      // Failed wide bind must restore loopback on the same port, retain retry state, then propagate failure; never advertise unserved LAN.
      console.error('[runtime] Failed to widen WebSocket transport for pairing:', error)
      await this.restoreLoopback(index, previousPort)
      throw error
    }
    // Track live wide transport before metadata write so persistence failure cannot orphan it outside shutdown.
    this.host.transports.replaceWebSocket(index, widened)
    try {
      // Persist any fallback port so paired endpoints match it on restart (STA-1511).
      if (this.options.port !== 0 && widened.transport.resolvedPort !== this.options.port) {
        writeWsFallbackPort(this.options.userDataPath, widened.transport.resolvedPort)
      }
      this.host.metadata.write()
    } catch (persistError) {
      // Persistence failure cannot undo an already-live tracked listener; in-memory endpoint is valid.
      console.error(
        '[runtime] Widened WebSocket listener but failed to persist pairing metadata:',
        persistError
      )
    }
  }

  // Restore a failed widen's loopback listener; retain loopback bound-host state for later exposure retry.
  private async restoreLoopback(index: number, previousPort: number): Promise<void> {
    let restored: ServingWebSocket
    try {
      restored = await this.listen({
        host: WS_BIND_HOST_LOOPBACK,
        port: previousPort,
        preferPinnedPort: true
      })
    } catch (recoveryError) {
      // If loopback recovery also fails, drop dead WS metadata; Unix still serves until restart.
      console.error(
        '[runtime] Failed to restore WebSocket transport after widen failure:',
        recoveryError
      )
      this.host.transports.dropWebSocket(index)
      this.boundHost = null
      try {
        this.host.metadata.write()
      } catch {
        // Metadata already describes the removed listener; no further recovery needed.
      }
      return
    }
    // Track restored loopback before persistence so write failure cannot orphan a live listener.
    this.host.transports.replaceWebSocket(index, restored)
    try {
      this.host.metadata.write()
    } catch (persistError) {
      // Keep serving through persistence failure; loopback is already live and tracked.
      console.error(
        '[runtime] Restored loopback WebSocket listener but failed to persist metadata:',
        persistError
      )
    }
  }

  // Default to loopback until explicit network pairing or a connected network-reach grant; local-only browser grants (STA-2370) and Relay-only phones (#36632) must never trigger reconnect exposure.
  private initialBindHost(): string {
    if (this.options.pinnedBindHost) {
      return this.options.pinnedBindHost
    }
    if (this.options.exposeNetworkByDefault) {
      return WS_BIND_HOST_ALL_INTERFACES
    }
    const hasConnectedNetworkDevice =
      this.host.identity.deviceRegistry
        ?.listDevices()
        .some((device) => device.lastSeenAt > 0 && device.pairingReach === 'network') ?? false
    return hasConnectedNetworkDevice ? WS_BIND_HOST_ALL_INTERFACES : WS_BIND_HOST_LOOPBACK
  }

  // Share WS construction/wiring between startup and pairing-time rebind.
  private async listen(options: {
    host: string
    port: number
    preferPinnedPort: boolean
    requirePinnedPort?: boolean
    fallbackPort?: number
  }): Promise<ServingWebSocket> {
    const { deviceRegistry, e2eeKeypair, botShareDevices } = this.host.identity
    if (!deviceRegistry || !e2eeKeypair) {
      throw new Error('WebSocket transport requires an initialized pairing identity')
    }
    const wsTransport = new WebSocketTransport({
      host: options.host,
      port: options.port,
      staticRoot: this.options.webClientRoot,
      ...this.host.admission.guardSources(this.sourceGuard),
      ...(options.fallbackPort !== undefined ? { fallbackPort: options.fallbackPort } : {}),
      ...(options.preferPinnedPort ? { preferPinnedPort: true } : {}),
      ...(options.requirePinnedPort ? { requirePinnedPort: true } : {}),
      fallbackLadder: wsFallbackPortLadder(this.options.port),
      forkAvoidPorts: this.servicePorts
    })
    const wiring = this.host.sockets.ensureWiring(deviceRegistry, e2eeKeypair, botShareDevices)
    this.detachFromSockets = wiring.attachTransport(wsTransport, (ws) =>
      wsTransport.peerSourceOf(ws)
    )

    try {
      await wsTransport.start()
    } catch (error) {
      // Detach listeners that failed to bind so session wiring never retains dead revocation targets.
      this.detachFromSockets?.()
      this.detachFromSockets = null
      throw error
    }
    this.boundHost = options.host
    return {
      transport: wsTransport,
      endpoint: formatWsEndpoint(options.host, wsTransport.resolvedPort)
    }
  }
}
