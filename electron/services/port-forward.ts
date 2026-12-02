import { createServer, connect, type Server as NetServer, type Socket } from 'net'
import type { Duplex } from 'stream'
import { BrowserWindow } from 'electron'
import { randomUUID } from 'crypto'
import type { Client, TcpConnectionDetails } from 'ssh2'
import { createDedicatedClient } from './ssh-pool'
import { log } from './logger'
import type { ForwardRuntime, PortForwardConfig, Server, ServerTunnel, TunnelState } from '../../src/types'

/**
 * SSH 隧道（端口转发）管理器。
 *
 * 每条隧道持有**独立**的 SSH 连接：停止隧道不会影响正在使用的终端/SFTP，
 * 远程转发的 `tcp connection` 监听也彼此隔离（修复了旧实现共享连接时多个
 * 远程转发互相抢连接、停止后不解绑远端端口的问题）。
 */

/** Anything we can pipe/destroy for byte accounting (net.Socket or ssh2 Channel). */
type ProxyStream = Duplex & { destroy(): void }

interface TunnelRuntime extends ForwardRuntime {
  state: TunnelState
  totalConnections: number
  bytesIn: number
  bytesOut: number
  attempts: number
  client?: Client
  listener?: NetServer
  /** open sockets/streams so we can destroy them on stop */
  sockets: Set<ProxyStream>
  /** remote forward bookkeeping */
  remoteBound?: boolean
  tcpHandler?: (details: TcpConnectionDetails, accept: () => ProxyStream) => void
  reconnectTimer?: NodeJS.Timeout
  desiredRunning: boolean
}

const tunnels = new Map<string, TunnelRuntime>()

/** serverId → open session count (shell/SFTP tabs), for session-owned tunnels */
const sessionRefs = new Map<string, number>()

const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 30000

function publicRt(rt: TunnelRuntime): ForwardRuntime {
  const {
    client: _c,
    listener: _l,
    sockets: _s,
    tcpHandler: _t,
    reconnectTimer: _r,
    desiredRunning: _d,
    remoteBound: _b,
    ...pub
  } = rt
  return pub
}

const emitTimers = new Map<string, NodeJS.Timeout>()
const emitLast = new Map<string, number>()

/**
 * 状态广播：状态切换立即发送；连接数/流量变化做 150ms trailing 合并，
 * 避免 SOCKS 高频短连接把渲染层刷爆。
 */
function emitStatus(rt: TunnelRuntime, immediate = false): void {
  const send = (): void => {
    const payload = publicRt(rt)
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue
      win.webContents.send('forward-status', payload)
    }
  }
  if (immediate) {
    const timer = emitTimers.get(rt.id)
    if (timer) clearTimeout(timer)
    emitTimers.delete(rt.id)
    emitLast.set(rt.id, Date.now())
    send()
    return
  }
  const now = Date.now()
  if (now - (emitLast.get(rt.id) || 0) >= 150) {
    emitLast.set(rt.id, now)
    send()
    return
  }
  if (!emitTimers.has(rt.id)) {
    const timer = setTimeout(() => {
      emitTimers.delete(rt.id)
      emitLast.set(rt.id, Date.now())
      send()
    }, 150)
    timer.unref?.()
    emitTimers.set(rt.id, timer)
  }
}

function patch(rt: TunnelRuntime, next: Partial<TunnelRuntime>): void {
  Object.assign(rt, next)
  emitStatus(rt)
}

export function listForwards(): ForwardRuntime[] {
  return [...tunnels.values()].map(publicRt)
}

export function getForward(id: string): ForwardRuntime | undefined {
  const rt = tunnels.get(id)
  return rt ? publicRt(rt) : undefined
}

/** Validate a config before touching the network; throws with a Chinese message. */
function validate(config: PortForwardConfig): void {
  const inRange = (p: number, min = 1) => Number.isInteger(p) && p >= min && p <= 65535
  if (!config.bindAddr?.trim()) throw new Error('监听地址不能为空')
  // 远程转发允许监听端口为 0：由服务端分配（见 TunnelEditor 提示）
  const minBind = config.kind === 'remote' ? 0 : 1
  if (!inRange(config.bindPort, minBind)) {
    throw new Error(`监听端口无效：${config.bindPort}${config.kind === 'remote' ? '（远程转发可填 0 由服务端分配）' : ''}`)
  }
  if (config.kind === 'dynamic') {
    // 动态转发是无认证 SOCKS5，绑定非回环地址等于开放匿名代理。
    const host = config.bindAddr.trim().toLowerCase()
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
      throw new Error('动态转发（SOCKS5）仅允许绑定回环地址，避免向局域网开放匿名代理')
    }
    return
  }
  if (!config.destHost?.trim()) throw new Error('目标地址不能为空')
  if (!inRange(config.destPort)) throw new Error(`目标端口无效：${config.destPort}`)
}

export async function forwardStart(
  server: Server,
  config: PortForwardConfig,
  owner: 'global' | 'session' = 'global'
): Promise<ForwardRuntime> {
  if (server.protocol !== 'ssh' && server.protocol !== 'sftp') {
    throw new Error('SSH 隧道仅支持 SSH / SFTP 服务器')
  }
  validate(config)

  const id = config.id || randomUUID()
  const existing = tunnels.get(id)
  if (existing) {
    // Re-starting an already running tunnel: tear it down first so we never
    // double-bind the local port or double-request the remote bind.
    await forwardStop(id)
  }

  const rt: TunnelRuntime = {
    id,
    serverId: server.id,
    owner,
    config: { ...config, id },
    active: false,
    connections: 0,
    state: 'starting',
    totalConnections: 0,
    bytesIn: 0,
    bytesOut: 0,
    attempts: 0,
    sockets: new Set(),
    desiredRunning: true,
    startedAt: undefined,
    error: undefined
  }
  tunnels.set(id, rt)

  try {
    const ok = await bringUp(rt, server)
    // 若启动过程中用户已停止（或该 id 被新实例替换），不要把状态改回 running。
    if (!ok || !stillWanted(rt)) {
      return publicRt(rt)
    }
  } catch (err) {
    if (!stillWanted(rt)) return publicRt(rt)
    const msg = err instanceof Error ? err.message : String(err)
    rt.desiredRunning = false
    rt.active = false
    rt.state = 'error'
    rt.error = msg
    emitStatus(rt, true)
    // Keep the record so the UI shows the failure + user can retry; drop the
    // heavy resources though.
    cleanupResources(rt)
    throw err
  }

  return publicRt(rt)
}

/** 运行态是否仍被需要（未被停止、且 map 中仍是同一实例）。 */
function stillWanted(rt: TunnelRuntime): boolean {
  return rt.desiredRunning && tunnels.get(rt.id) === rt
}

/** Establish the SSH connection and attach the forwarding machinery. */
async function bringUp(rt: TunnelRuntime, server: Server): Promise<boolean> {
  const client = await createDedicatedClient(server)
  if (!stillWanted(rt)) {
    try {
      client.end()
    } catch {
      /* ignore */
    }
    return false
  }
  rt.client = client
  attachClientLifecycle(rt, server, client)

  let ok: boolean
  if (rt.config.kind === 'local') {
    ok = await startLocalListener(rt)
  } else if (rt.config.kind === 'remote') {
    ok = await startRemoteBind(rt, client)
  } else {
    ok = await startDynamicListener(rt)
  }
  if (!ok || !stillWanted(rt)) return false

  rt.active = true
  rt.state = 'running'
  rt.error = undefined
  rt.attempts = 0
  rt.startedAt = Date.now()
  emitStatus(rt, true)
  log('tunnel running', rt.id, rt.config.kind, `${rt.config.bindAddr}:${rt.config.bindPort}`)
  return true
}

function attachClientLifecycle(rt: TunnelRuntime, server: Server, client: Client): void {
  const onClose = (): void => handleConnectionLost(rt, server, client)
  client.on('close', onClose)
  client.on('end', onClose)
  client.on('error', (err) => {
    log('tunnel ssh error', rt.id, err?.message || err)
  })
}

function handleConnectionLost(rt: TunnelRuntime, server: Server, client: Client): void {
  // 旧连接的 close 不能影响重连后的新连接
  if (rt.client !== client) return
  if (!rt.desiredRunning || rt.state === 'stopped') return
  // Tear down transport-bound pieces but KEEP the local listener alive so
  // callers see "reconnecting" instead of a refused port.
  detachRemoteBind(rt)
  client.removeAllListeners('close')
  client.removeAllListeners('end')
  client.removeAllListeners('error')
  // 保留一个 no-op error 监听，吸收半关闭后的迟到错误，避免主进程崩溃
  client.on('error', () => {})
  try {
    client.end()
  } catch {
    /* ignore */
  }
  try {
    client.destroy?.()
  } catch {
    /* ignore */
  }
  rt.client = undefined
  closeTunnelSockets(rt)
  scheduleReconnect(rt, server)
}

function scheduleReconnect(rt: TunnelRuntime, server: Server): void {
  if (!rt.desiredRunning || rt.reconnectTimer) return
  rt.attempts += 1
  const delay = Math.min(RECONNECT_BASE_MS * 2 ** (rt.attempts - 1), RECONNECT_MAX_MS)
  rt.active = false
  rt.state = 'reconnecting'
  rt.error = rt.error || 'SSH 连接已断开，正在自动重连…'
  emitStatus(rt, true)
  rt.reconnectTimer = setTimeout(async () => {
    rt.reconnectTimer = undefined
    if (!rt.desiredRunning) return
    try {
      const ok = await bringUp(rt, server)
      if (ok) log('tunnel reconnected', rt.id, 'after attempts', rt.attempts)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      rt.error = msg
      emitStatus(rt)
      if (rt.desiredRunning) scheduleReconnect(rt, server)
    }
  }, delay)
}

/* ------------------------------- local ------------------------------- */

async function startLocalListener(rt: TunnelRuntime): Promise<boolean> {
  if (rt.listener) return true
  const { bindAddr, bindPort, destHost, destPort } = rt.config
  const netServer = createServer((socket: Socket) => {
    acceptLocalConnection(rt, socket, destHost, destPort)
  })
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => {
      netServer.removeListener('listening', onListening)
      reject(err)
    }
    const onListening = (): void => {
      netServer.removeListener('error', onError)
      resolve()
    }
    netServer.once('error', onError)
    netServer.once('listening', onListening)
    netServer.listen(bindPort, bindAddr || '127.0.0.1')
  })
  netServer.on('error', (err) => {
    log('tunnel local listener error', rt.id, err.message)
    if (rt.desiredRunning) {
      rt.error = err.message
      emitStatus(rt)
    }
  })
  // listen 期间可能已被停止：此时必须关闭刚创建的监听，避免端口泄漏
  if (!stillWanted(rt)) {
    try {
      netServer.close()
    } catch {
      /* ignore */
    }
    return false
  }
  rt.listener = netServer
  return true
}

function acceptLocalConnection(rt: TunnelRuntime, socket: Socket, destHost: string, destPort: number): void {
  const client = rt.client
  if (!client || !rt.active) {
    socket.destroy()
    return
  }
  rt.connections += 1
  rt.totalConnections += 1
  rt.sockets.add(socket)
  emitStatus(rt)

  client.forwardOut(
    '127.0.0.1',
    0,
    destHost,
    destPort,
    (err, stream) => {
      if (err) {
        log('tunnel forwardOut failed', rt.id, err.message)
        socket.destroy()
        releaseConnection(rt, socket)
        return
      }
      rt.sockets.add(stream as unknown as ProxyStream)
      trackPair(rt, socket, stream as unknown as ProxyStream)
      socket.pipe(stream)
      stream.pipe(socket)
      const finish = (): void => {
        releaseConnection(rt, socket, stream as unknown as ProxyStream)
      }
      socket.on('close', finish)
      stream.on('close', finish)
      socket.on('error', () => stream.end())
      stream.on('error', () => socket.destroy())
    }
  )
}

/* ------------------------------- remote ------------------------------ */

async function startRemoteBind(rt: TunnelRuntime, client: Client): Promise<boolean> {
  const { bindAddr, bindPort, destHost, destPort } = rt.config
  // Dedicated SSH connection per tunnel ⇒ only this tunnel's remote bind
  // produces `tcp connection` events here. We still guard by bound port.
  const handler = (details: TcpConnectionDetails, accept: () => ProxyStream): void => {
    if (rt.remoteBoundPort && details.destPort !== rt.remoteBoundPort) return
    const stream = accept()
    rt.connections += 1
    rt.totalConnections += 1
    rt.sockets.add(stream)
    emitStatus(rt)
    const dial = connect(destPort, destHost) as unknown as ProxyStream
    rt.sockets.add(dial)
    trackPair(rt, dial, stream)
    dial.on('connect', () => {
      stream.pipe(dial)
      dial.pipe(stream)
    })
    dial.on('error', (e: Error) => {
      log('tunnel remote dial failed', rt.id, e.message)
      stream.end()
      releaseConnection(rt, stream, dial)
    })
    const finish = (): void => releaseConnection(rt, stream, dial)
    stream.on('close', finish)
    dial.on('close', finish)
  }
  rt.tcpHandler = handler
  client.on('tcp connection', handler as never)

  const bound = await new Promise<number>((resolve, reject) => {
    client.forwardIn(bindAddr || '', bindPort, (err, boundPort) => {
      if (err) {
        reject(
          new Error(
            `${err.message}${/administratively prohibited|listen/i.test(err.message) ? '（服务端可能禁止远程转发或未开启 GatewayPorts）' : ''}`
          )
        )
        return
      }
      resolve(boundPort ?? bindPort)
    })
  })
  if (!stillWanted(rt)) {
    // 绑定期间被停止：撤销远端监听，避免服务端端口残留
    try {
      client.removeListener('tcp connection', handler as never)
      client.unforwardIn(bindAddr || '', bound)
    } catch {
      /* ignore */
    }
    rt.tcpHandler = undefined
    return false
  }
  rt.remoteBoundPort = bound
  rt.remoteBound = true
  return true
}

function detachRemoteBind(rt: TunnelRuntime): void {
  if (rt.client && rt.tcpHandler) {
    rt.client.removeListener('tcp connection', rt.tcpHandler as never)
  }
  if (rt.client && rt.remoteBound) {
    try {
      // 端口 0 时服务端分配了实际端口，必须按实际端口解绑。
      rt.client.unforwardIn(rt.config.bindAddr || '', rt.remoteBoundPort ?? rt.config.bindPort)
    } catch (err) {
      log('unforwardIn failed', rt.id, err)
    }
  }
  rt.remoteBound = false
  rt.remoteBoundPort = undefined
  rt.tcpHandler = undefined
}

/* ------------------------------- dynamic ----------------------------- */

async function startDynamicListener(rt: TunnelRuntime): Promise<boolean> {
  if (rt.listener) return true
  const { bindAddr, bindPort } = rt.config
  const socks = createServer((socket: Socket) => {
    rt.sockets.add(socket)
    handleSocks5(rt, socket)
  })
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => {
      socks.removeListener('listening', onListening)
      reject(err)
    }
    const onListening = (): void => {
      socks.removeListener('error', onError)
      resolve()
    }
    socks.once('error', onError)
    socks.once('listening', onListening)
    socks.listen(bindPort, bindAddr || '127.0.0.1')
  })
  socks.on('error', (err) => {
    log('tunnel socks listener error', rt.id, err.message)
    if (rt.desiredRunning) {
      rt.error = err.message
      emitStatus(rt)
    }
  })
  if (!stillWanted(rt)) {
    try {
      socks.close()
    } catch {
      /* ignore */
    }
    return false
  }
  rt.listener = socks
  return true
}

function handleSocks5(rt: TunnelRuntime, socket: Socket): void {
  let stage: 'auth' | 'req' | 'done' = 'auth'
  let buf = Buffer.alloc(0)
  rt.connections += 1
  rt.totalConnections += 1
  emitStatus(rt)
  const release = (): void => releaseConnection(rt, socket)

  const onData = (chunk: Buffer): void => {
    buf = Buffer.concat([buf, chunk])
    if (stage === 'auth' && buf.length >= 2) {
      const ver = buf[0]
      const n = buf[1]
      if (ver !== 0x05) {
        socket.destroy()
        release()
        return
      }
      if (buf.length >= 2 + n) {
        socket.write(Buffer.from([0x05, 0x00])) // no auth
        buf = buf.subarray(2 + n)
        stage = 'req'
      }
    }
    if (stage === 'req' && buf.length >= 4) {
      if (buf[0] !== 0x05) {
        socket.destroy()
        release()
        return
      }
      const cmd = buf[1]
      const atyp = buf[3]
      let host = ''
      let offset = 4
      // Wait for the full address before branching — a header split across TCP
      // segments must not be mistaken for an unsupported address type.
      if (atyp === 0x01) {
        if (buf.length < 10) return
        host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`
        offset = 8
      } else if (atyp === 0x03) {
        if (buf.length < 5) return
        const len = buf[4]
        if (buf.length < 5 + len + 2) return
        host = buf.subarray(5, 5 + len).toString('utf8')
        offset = 5 + len
      } else if (atyp === 0x04) {
        if (buf.length < 22) return
        const parts: number[] = []
        for (let i = 0; i < 16; i += 2) parts.push(buf.readUInt16BE(4 + i))
        host = parts.map((x) => x.toString(16)).join(':')
        offset = 20
      } else {
        socket.write(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
        socket.destroy()
        release()
        return
      }
      if (buf.length < offset + 2) return
      if (cmd !== 0x01) {
        // Only CONNECT is supported; reply "command not supported".
        socket.write(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
        socket.destroy()
        release()
        return
      }
      const port = buf.readUInt16BE(offset)
      const rest = buf.subarray(offset + 2)
      buf = Buffer.alloc(0)
      stage = 'done'
      socket.removeListener('data', onData)

      if (!rt.active || !rt.client) {
        socket.write(Buffer.from([0x05, 0x01, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
        socket.destroy()
        release()
        return
      }
      rt.client.forwardOut('127.0.0.1', 0, host, port, (err, stream) => {
        if (err) {
          socket.write(Buffer.from([0x05, 0x01, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
          socket.destroy()
          release()
          return
        }
        socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
        rt.sockets.add(stream as unknown as ProxyStream)
        trackPair(rt, socket, stream as unknown as ProxyStream)
        socket.pipe(stream)
        stream.pipe(socket)
        // Hand back any bytes pipelined after the CONNECT request.
        if (rest.length) socket.unshift(rest)
        const finish = (): void => {
          releaseConnection(rt, socket, stream as unknown as ProxyStream)
        }
        socket.on('close', finish)
        stream.on('close', finish)
        socket.on('error', () => stream.end())
        stream.on('error', () => socket.destroy())
      })
    }
  }
  socket.on('data', onData)
  socket.on('error', () => {
    socket.destroy()
    release()
  })
  socket.on('close', release)
}

/* ------------------------------ helpers ------------------------------ */

/**
 * Byte accounting for a proxied pair. `local` is the endpoint facing the app /
 * SOCKS client (traffic it sends = bytesOut), `remote` faces the SSH channel
 * (traffic it sends = bytesIn). Listeners are passive; pipe still moves data.
 */
function trackPair(rt: TunnelRuntime, local: ProxyStream, remote: ProxyStream): void {
  local.on('data', (chunk: Buffer) => {
    rt.bytesOut += chunk.length
  })
  remote.on('data', (chunk: Buffer) => {
    rt.bytesIn += chunk.length
  })
}

function releaseConnection(rt: TunnelRuntime, ...socks: (ProxyStream | undefined)[]): void {
  let touched = false
  for (const s of socks) {
    if (s && rt.sockets.delete(s)) touched = true
  }
  if (!touched) return
  rt.connections = Math.max(0, rt.connections - 1)
  emitStatus(rt)
}

function closeTunnelSockets(rt: TunnelRuntime): void {
  for (const s of rt.sockets) {
    try {
      s.destroy()
    } catch {
      /* ignore */
    }
  }
  rt.sockets.clear()
  if (rt.connections !== 0) {
    rt.connections = 0
    emitStatus(rt)
  }
}

function cleanupResources(rt: TunnelRuntime): void {
  if (rt.reconnectTimer) {
    clearTimeout(rt.reconnectTimer)
    rt.reconnectTimer = undefined
  }
  detachRemoteBind(rt)
  closeTunnelSockets(rt)
  if (rt.listener) {
    try {
      rt.listener.close()
    } catch {
      /* ignore */
    }
    rt.listener = undefined
  }
  if (rt.client) {
    try {
      rt.client.end()
      rt.client.destroy?.()
    } catch {
      /* ignore */
    }
    rt.client.removeAllListeners()
    rt.client = undefined
  }
}

export async function forwardStop(id: string): Promise<void> {
  const rt = tunnels.get(id)
  if (!rt) return
  rt.desiredRunning = false
  rt.state = 'stopped'
  rt.active = false
  const timer = emitTimers.get(id)
  if (timer) {
    clearTimeout(timer)
    emitTimers.delete(id)
  }
  cleanupResources(rt)
  emitStatus(rt, true)
  tunnels.delete(id)
  emitLast.delete(id)
}

export async function forwardStopAll(serverId?: string): Promise<void> {
  for (const [id, rt] of [...tunnels]) {
    if (!serverId || rt.serverId === serverId) await forwardStop(id)
  }
}

/** Stop every tunnel whose server was removed/edited away. */
export function forwardStopForMissingServers(validServerIds: Set<string>): void {
  for (const [id, rt] of [...tunnels]) {
    if (!validServerIds.has(rt.serverId)) void forwardStop(id)
  }
  for (const serverId of [...sessionRefs.keys()]) {
    if (!validServerIds.has(serverId)) sessionRefs.delete(serverId)
  }
}

/* ------------------------------------------------------------------ */
/* Session-owned tunnels (Xshell-style: bound to a server connection) */
/* ------------------------------------------------------------------ */

/**
 * A shell/SFTP tab opened for `server`. Increments the refcount and starts
 * every `mode === 'session'` tunnel that isn't running yet. Idempotent per
 * additional session; safe to call on reconnects.
 */
export async function sessionOpened(server: Server): Promise<void> {
  const next = (sessionRefs.get(server.id) ?? 0) + 1
  sessionRefs.set(server.id, next)
  const list = (server.tunnels || []).filter((t) => (t.mode ?? 'session') === 'session')
  for (const cfg of list) {
    const cur = tunnels.get(cfg.id)
    if (cur && (cur.state === 'running' || cur.state === 'starting' || cur.state === 'reconnecting')) continue
    try {
      await forwardStart(server, cfg, 'session')
    } catch (err) {
      log('session tunnel start failed', server.id, cfg.id, err instanceof Error ? err.message : err)
    }
  }
}

/**
 * A shell/SFTP tab closed for `server`. Drops the refcount; when the last
 * session goes away, stops only the session-owned tunnels (manual/global ones
 * keep running).
 */
export async function sessionClosed(serverId: string): Promise<void> {
  const next = (sessionRefs.get(serverId) ?? 0) - 1
  if (next > 0) {
    sessionRefs.set(serverId, next)
    return
  }
  sessionRefs.delete(serverId)
  for (const [id, rt] of [...tunnels]) {
    if (rt.serverId === serverId && rt.owner === 'session') await forwardStop(id)
  }
}
