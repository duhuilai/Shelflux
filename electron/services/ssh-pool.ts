import { Client, type ConnectConfig, type SFTPWrapper } from 'ssh2'
import { createHash } from 'crypto'
import { findKnownHost, knownHostsFor, trustHost, upgradeKnownHost } from './known-hosts'
import { decideHostKey } from './host-identity'
import type { Server, TestConnectionResult } from '../../src/types'

export interface PoolEntry {
  client: Client
  serverId: string
  host: string
  port: number
  lastHealthCheck: number
  /** 经哪个跳板建立（用于跳板凭据变更后失效池条目） */
  jumpServerId?: string
  sftp?: SFTPWrapper
  sftpLastUsed: number
  /** ProxyJump：与本条目同生命周期的跳板客户端，销毁本条目时必须一并 end */
  jumpClient?: Client
}

const pool = new Map<string, PoolEntry>()
const inflightConnect = new Map<string, Promise<PoolEntry>>()
const inflightSftp = new Map<string, Promise<SFTPWrapper>>()
const cancelledTransfers = new Set<string>()

/** Keepalive settings synced from the renderer (settings · terminal). */
export interface KeepaliveSettings {
  /** Seconds between probes; 0 = disabled */
  interval: number
  /** Unanswered probes before the connection is dropped */
  count: number
}

const keepalive: KeepaliveSettings = { interval: 10, count: 6 }

export function setKeepaliveSettings(s: Partial<KeepaliveSettings>): void {
  if (typeof s.interval === 'number' && Number.isFinite(s.interval)) {
    keepalive.interval = Math.max(0, Math.min(3600, Math.round(s.interval)))
  }
  if (typeof s.count === 'number' && Number.isFinite(s.count)) {
    keepalive.count = Math.max(0, Math.min(100, Math.round(s.count)))
  }
}

export function getKeepaliveSettings(): KeepaliveSettings {
  return { ...keepalive }
}

export function isCancelled(taskId: string): boolean {
  return cancelledTransfers.has(taskId)
}

export function markCancelled(taskId: string): void {
  cancelledTransfers.add(taskId)
}

export function clearCancelled(taskId: string): void {
  cancelledTransfers.delete(taskId)
}

function poolKey(server: Server): string {
  const base = server.id || `${server.host}:${resolvePort(server)}:${server.username || ''}`
  // 同一服务器经不同跳板（或直连）建立的连接不可互换，key 必须区分
  return `${base}|j:${server.jumpServerId || ''}`
}

/** 导出给单测：连接池 key 规则（含 jumpServerId） */
export function poolKeyForTest(server: Server): string {
  return poolKey(server)
}

function fingerprintFromRawKey(key: Buffer): { keyType: string; fingerprint: string } {
  // raw SSH public key blob: uint32 len + type string + key data
  let keyType = 'unknown'
  try {
    const keyTypeLen = key.readUInt32BE(0)
    if (keyTypeLen > 0 && keyTypeLen < 64 && 4 + keyTypeLen <= key.length) {
      keyType = key.subarray(4, 4 + keyTypeLen).toString('utf8')
    }
  } catch {
    /* keep unknown */
  }
  const fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64')
  return { keyType, fingerprint }
}

function resolvePort(server: Server): number {
  if (server.port && server.port > 0) return server.port
  if (server.protocol === 'telnet') return 23
  if (server.protocol === 'rlogin') return 513
  return 22
}

function isSocketAlive(client: Client): boolean {
  const sock = (client as unknown as { _sock?: { destroyed?: boolean; readable?: boolean; writable?: boolean } })._sock
  if (!sock) return false
  if (sock.destroyed) return false
  // readable/writable false means the stream is ended
  if (sock.readable === false || sock.writable === false) return false
  return true
}

async function connectViaProxy(
  server: Server,
  destHost: string,
  destPort: number
): Promise<import('net').Socket> {
  const net = await import('net')
  const { kind, host, port, username, password } = server.proxy!
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port })
    const u = username || ''
    const p = password || ''
    let settled = false
    let buf = Buffer.alloc(0)
    let stage: 'http' | 'method' | 'auth' | 'connect' = kind === 'http' ? 'http' : 'method'

    const fail = (err: Error) => {
      if (settled) return
      settled = true
      sock.destroy()
      reject(err)
    }
    // 握手完成：先移除握手监听器，再把同批多出的字节（如 SSH banner）塞回流，
    // 交给后续 ssh2 读取；否则残留监听器会把首个数据分片当握手应答而销毁 socket
    const finishOk = (rest: Buffer) => {
      if (settled) return
      settled = true
      sock.setTimeout(0)
      sock.removeListener('data', onData)
      sock.removeListener('error', fail)
      if (rest.length) sock.unshift(rest)
      resolve(sock)
    }
    const sendConnect = () => {
      const hostBuf = Buffer.from(destHost, 'utf8')
      sock.write(
        Buffer.concat([
          Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]),
          hostBuf,
          Buffer.from([(destPort >> 8) & 0xff, destPort & 0xff])
        ])
      )
    }
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      if (stage === 'http') {
        const idx = buf.indexOf('\r\n\r\n')
        if (idx < 0) return
        const header = buf.subarray(0, idx).toString('utf8')
        const status = header.split(' ')[1]
        if (status !== '200') return fail(new Error(`代理 CONNECT 失败: ${status || header.slice(0, 80)}`))
        finishOk(buf.subarray(idx + 4))
      } else if (stage === 'method') {
        if (buf.length < 2) return
        if (buf[0] !== 0x05) return fail(new Error('SOCKS5 握手失败'))
        if (buf[1] === 0x02) {
          const ub = Buffer.from(u, 'utf8')
          const pb = Buffer.from(p, 'utf8')
          sock.write(Buffer.concat([Buffer.from([0x01, ub.length]), ub, Buffer.from([pb.length]), pb]))
          buf = buf.subarray(2)
          stage = 'auth'
        } else if (buf[1] === 0x00) {
          buf = buf.subarray(2)
          sendConnect()
          stage = 'connect'
        } else {
          return fail(new Error('SOCKS5 认证方式不支持'))
        }
      } else if (stage === 'auth') {
        if (buf.length < 2) return
        if (buf[1] !== 0x00) return fail(new Error('SOCKS5 认证失败'))
        buf = buf.subarray(2)
        sendConnect()
        stage = 'connect'
      } else if (stage === 'connect') {
        if (buf.length < 4) return
        if (buf[0] !== 0x05) return fail(new Error('SOCKS5 连接失败'))
        if (buf[1] !== 0x00) return fail(new Error(`SOCKS5 连接失败: ${buf[1]}`))
        const atyp = buf[3]
        let need: number
        if (atyp === 0x01) need = 10
        else if (atyp === 0x03) {
          if (buf.length < 5) return
          need = 7 + buf[4]
        } else if (atyp === 0x04) need = 22
        else return fail(new Error('SOCKS5 应答地址类型未知'))
        if (buf.length < need) return
        finishOk(buf.subarray(need))
      }
    }

    sock.setTimeout(20000, () => fail(new Error('代理连接超时')))
    sock.once('error', fail)
    sock.once('connect', () => {
      if (kind === 'http') {
        const auth = u
          ? `Proxy-Authorization: Basic ${Buffer.from(`${u}:${p}`).toString('base64')}\r\n`
          : ''
        sock.write(`CONNECT ${destHost}:${destPort} HTTP/1.1\r\nHost: ${destHost}:${destPort}\r\n${auth}\r\n`)
      } else {
        sock.write(Buffer.from([0x05, u ? 0x02 : 0x01, ...(u ? [0x00, 0x02] : [0x00])]))
      }
      sock.on('data', onData)
    })
  })
}

export function buildConnectConfig(server: Server): ConnectConfig {
  const port = resolvePort(server)
  const cfg: ConnectConfig = {
    host: server.host,
    port,
    username: server.username || 'root',
    readyTimeout: 30000,
    // 0 = 禁用 keepalive（ssh2 对 interval<=0 不发送探测包）
    keepaliveInterval: keepalive.interval > 0 ? keepalive.interval * 1000 : 0,
    keepaliveCountMax: keepalive.count,
    tryKeyboard: true,
    // Only algorithms known to this ssh2 build — unsupported names throw
    // "Unsupported algorithm: ..." at Client.connect
    algorithms: {
      kex: [
        'curve25519-sha256',
        'curve25519-sha256@libssh.org',
        'ecdh-sha2-nistp256',
        'ecdh-sha2-nistp384',
        'ecdh-sha2-nistp521',
        'diffie-hellman-group-exchange-sha256',
        'diffie-hellman-group14-sha256',
        'diffie-hellman-group14-sha1'
      ],
      cipher: [
        'aes128-gcm@openssh.com',
        'aes256-gcm@openssh.com',
        'aes128-ctr',
        'aes192-ctr',
        'aes256-ctr',
        'aes128-cbc',
        'aes256-cbc'
      ],
      hmac: ['hmac-sha2-256', 'hmac-sha2-512', 'hmac-sha1'],
      serverHostKey: [
        'ssh-ed25519',
        'ecdsa-sha2-nistp256',
        'ecdsa-sha2-nistp384',
        'ecdsa-sha2-nistp521',
        'rsa-sha2-512',
        'rsa-sha2-256',
        'ssh-rsa'
      ]
    }
  }
  if (server.privateKey) {
    cfg.privateKey = server.privateKey
    if (server.passphrase) cfg.passphrase = server.passphrase
  }
  if (server.password) cfg.password = server.password
  // SSH Agent 转发：仅在开启且本机有 SSH_AUTH_SOCK 时启用。
  // ssh2 语义：agentForward=true 必须同时设置有效 agent 路径，否则 connect 直接抛错。
  const agentSock = process.env.SSH_AUTH_SOCK
  if (server.agentForwarding && agentSock) {
    cfg.agent = agentSock
    cfg.agentForward = true
  }
  return cfg
}

/**
 * Health check without exec — SFTP-only accounts (ForceCommand internal-sftp)
 * reject exec and would destroy healthy connections on every probe.
 * Use socket liveness + optional lightweight SFTP stat with timeout.
 * A response (Ok or Err) means alive; only timeout means dead.
 */
async function isEntryAlive(entry: PoolEntry): Promise<boolean> {
  if (!isSocketAlive(entry.client)) return false

  // Prefer SFTP probe when we already have a session — never exec
  if (entry.sftp) {
    return new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (ok: boolean) => {
        if (settled) return
        settled = true
        resolve(ok)
      }
      const timer = setTimeout(() => finish(false), 8000)
      try {
        entry.sftp!.stat('/', (err) => {
          clearTimeout(timer)
          // any response = alive
          finish(true)
          void err
        })
      } catch {
        clearTimeout(timer)
        finish(false)
      }
    })
  }

  // No SFTP session yet — socket-level check is enough (keepalive handles dead peers)
  return true
}

export async function getSshClient(server: Server, jump?: Server): Promise<PoolEntry> {
  const key = poolKey(server)

  // Dedup concurrent connects for the same server
  const pending = inflightConnect.get(key)
  if (pending) return pending

  const promise = (async (): Promise<PoolEntry> => {
    const existing = pool.get(key)
    if (existing && existing.client) {
      const now = Date.now()
      if (now - existing.lastHealthCheck > 15000) {
        existing.lastHealthCheck = now
        const alive = await isEntryAlive(existing)
        if (alive) return existing
        destroyEntry(key, existing)
      } else {
        return existing
      }
    }
    return connectSshWithRetry(server, key, 3, jump)
  })()

  inflightConnect.set(key, promise)
  try {
    return await promise
  } finally {
    inflightConnect.delete(key)
  }
}

function isTransientNetError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.message} ${(err as NodeJS.ErrnoException).code || ''}` : String(err)
  return /EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|ECONNRESET|EAI_AGAIN|Timed out while waiting for handshake/i.test(msg)
}

/** Hosts where in-app direct TCP is known to fail (Local Network / VPN policy) */
const needLaunchdTunnel = new Set<string>()

async function connectSshWithRetry(
  server: Server,
  key: string,
  attempts = 3,
  jump?: Server
): Promise<PoolEntry> {
  let lastErr: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await connectSsh(server, key, jump)
    } catch (err) {
      lastErr = err
      if (i < attempts - 1 && isTransientNetError(err)) {
        await new Promise((r) => setTimeout(r, 600 + i * 500))
        continue
      }
      throw err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
}

/** ProxyJump：仅当目标声明了 jumpServerId、解析到有效跳板且不是自身时生效 */
function usableJump(server: Server, jump?: Server): Server | undefined {
  if (!server.jumpServerId || !jump) return undefined
  if (jump.id === server.id) return undefined
  return jump
}

/**
 * 先连跳板（用跳板自己的凭据/代理配置；不支持多级链），
 * 再通过 forwardOut（direct-tcpip）打开到目标 host:port 的流。
 * 错误文案区分「跳板连接失败」与「跳板拒绝转发」。
 */
async function openJumpStream(
  jump: Server,
  destHost: string,
  destPort: number
): Promise<{ stream: import('stream').Duplex; jumpClient: Client }> {
  let jumpClient: Client
  try {
    // 注意：createDedicatedClient 只按跳板自身连接，不跟随 jump.jumpServerId（单级跳板）
    jumpClient = await createDedicatedClient(jump)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`跳板连接失败：${msg}`)
  }
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        jumpClient.end()
      } catch {
        /* ignore */
      }
      reject(new Error('跳板转发超时（15s）：direct-tcpip 未建立'))
    }, 15_000)
    jumpClient.forwardOut('127.0.0.1', 0, destHost, destPort, (err, stream) => {
      if (settled) {
        try {
          ;(stream as unknown as { destroy?: () => void })?.destroy?.()
        } catch {
          /* ignore */
        }
        return
      }
      settled = true
      clearTimeout(timer)
      if (err) {
        try {
          jumpClient.end()
        } catch {
          /* ignore */
        }
        reject(new Error(`跳板拒绝转发：${err.message}`))
        return
      }
      resolve({ stream: stream as unknown as import('stream').Duplex, jumpClient })
    })
  })
}

async function connectSsh(server: Server, key: string, jump?: Server): Promise<PoolEntry> {
  const port = resolvePort(server)
  const j = usableJump(server, jump)
  return new Promise((resolve, reject) => {
    const client = new Client()
    let settled = false
    let jumpClientRef: Client | undefined

    const endJumpClient = () => {
      if (!jumpClientRef) return
      try {
        jumpClientRef.end()
      } catch {
        /* ignore */
      }
      jumpClientRef = undefined
    }

    const done = (fn: () => void) => {
      if (settled) return
      settled = true
      fn()
    }

    client.on('ready', () => {
      const entry: PoolEntry = {
        client,
        serverId: server.id,
        host: server.host,
        port,
        lastHealthCheck: Date.now(),
        sftpLastUsed: 0,
        jumpServerId: j?.id,
        jumpClient: jumpClientRef
      }
      // drop any stale entry with same key that isn't this client
      const prev = pool.get(key)
      pool.set(key, entry)
      if (prev && prev.client !== client) {
        try {
          prev.client.end()
        } catch {
          /* ignore */
        }
        if (prev.jumpClient) {
          try {
            prev.jumpClient.end()
          } catch {
            /* ignore */
          }
        }
      }
      done(() => resolve(entry))
    })

    client.on('error', (err) => {
      done(() => {
        endJumpClient()
        reject(err)
      })
    })

    client.on('close', () => {
      const e = pool.get(key)
      if (e && e.client === client) {
        pool.delete(key)
      }
      // 目标连接断开：跳板客户端随之释放，避免跳板侧连接泄漏
      endJumpClient()
    })

    const connect = (sock?: import('net').Socket | import('stream').Duplex) => {
      const cfg = buildConnectConfig(server)
      if (sock) {
        ;(cfg as { sock?: unknown }).sock = sock
        delete cfg.host
        delete cfg.port
      }
      ;(cfg as Record<string, unknown>).hostHash = null
      ;(cfg as ConnectConfig & { hostVerifier?: (key: Buffer) => boolean }).hostVerifier = (
        keyBuf: Buffer
      ) => verifyHost(server, port, keyBuf)

      try {
        client.connect(cfg)
      } catch (err) {
        done(() => {
          endJumpClient()
          reject(err instanceof Error ? err : new Error(String(err)))
        })
      }
    }

    // ProxyJump：目标不走本地直连/TLS 拨号，而是经跳板 direct-tcpip 的流
    if (j) {
      void (async () => {
        try {
          const { stream, jumpClient } = await openJumpStream(j, server.host, port)
          if (settled) {
            try {
              jumpClient.end()
            } catch {
              /* ignore */
            }
            return
          }
          jumpClientRef = jumpClient
          connect(stream)
        } catch (err) {
          void import('./logger').then(({ log }) => log('proxyjump fail', server.host, err))
          done(() => {
            endJumpClient()
            reject(err instanceof Error ? err : new Error(String(err)))
          })
        }
      })()
      return
    }

    // Prefer launchd tunnel first: macOS Local Network blocks Shelflux's own
    // sockets, while launchd-spawned ssh can reach LAN hosts (confirmed in logs).
    // Direct dial remains as fallback when tunnel is unavailable.
    void (async () => {
      try {
        const dialed = await dialServerSocket(server, port)
        connect(dialed.sock)
      } catch (err) {
        void import('./logger').then(({ log }) => log('ssh dial fail', server.host, port, err))
        done(() => reject(err instanceof Error ? err : new Error(String(err))))
      }
    })()
  })
}

/**
 * Establish the raw TCP socket toward an SSH server, honouring HTTP/SOCKS proxy
 * config and the macOS launchd system-ssh fallback used by shells/SFTP.
 * The returned `stop` releases any helper resources (e.g. the launchd job).
 */
export async function dialServerSocket(
  server: Server,
  port = resolvePort(server)
): Promise<{ sock: import('net').Socket; stop?: () => void }> {
  if (server.proxy && server.proxy.kind !== 'none' && server.proxy.host) {
    return { sock: await connectViaProxy(server, server.host, port) }
  }
  const { getLaunchdTunnel, getLaunchdRelay } = await import('./ssh-system')
  const hostKey = `${server.host}:${port}`
  let sock: import('net').Socket | null = null
  let stopLaunchd: (() => void) | undefined
  // Skip slow multi-NIC tcpDial when we already know direct path fails
  if (!needLaunchdTunnel.has(hostKey)) {
    try {
      sock = await tcpDial(server.host, port, 2500)
    } catch {
      needLaunchdTunnel.add(hostKey)
      sock = null
    }
  }
  if (!sock) {
    // 优先 launchd 原始 TCP 中继：不依赖目标服务器 AllowTcpForwarding
    try {
      const relay = await getLaunchdRelay(server)
      stopLaunchd = relay.stop
      sock = await tcpDial('127.0.0.1', relay.port, 4000)
      void import('./logger').then(({ log }) =>
        log('using launchd relay', server.host, '->', relay.port)
      )
    } catch (relayErr) {
      void import('./logger').then(({ log }) =>
        log('launchd relay unavailable, try ssh tunnel', server.host, relayErr)
      )
      try {
        const tunnel = await getLaunchdTunnel(server)
        stopLaunchd = tunnel.stop
        sock = await tcpDial('127.0.0.1', tunnel.port, 4000)
        void import('./logger').then(({ log }) =>
          log('using launchd tunnel', server.host, '->', tunnel.port)
        )
      } catch (tunErr) {
        void import('./logger').then(({ log }) =>
          log('launchd tunnel unavailable, direct dial', server.host, tunErr)
        )
        try {
          stopLaunchd?.()
        } catch {
          /* ignore */
        }
        stopLaunchd = undefined
        sock = await tcpDial(server.host, port, 6000)
      }
    }
  }
  if (!sock) throw new Error(`无法建立到 ${server.host}:${port} 的连接`)
  return { sock, stop: stopLaunchd }
}

/**
 * Create a standalone (non-pooled) SSH client for one feature — currently the
 * SSH tunnel manager. Tunnels must not share the shell/SFTP connection so that
 * stopping a tunnel never disturbs live sessions, and remote-forward listeners
 * stay isolated per tunnel.
 */
export async function createDedicatedClient(server: Server): Promise<Client> {
  const port = resolvePort(server)
  // 注意：不要在这里调用 dialServerSocket 返回的 stop()。
  // 它指向 getLaunchdTunnel 缓存并复用的系统 ssh 进程；隧道握手成功后杀掉它，
  // 会连带断开同服务器正在使用的 Shell/SFTP。launchd 隧道由退出时统一清理。
  const { sock } = await dialServerSocket(server, port)
  return new Promise<Client>((resolve, reject) => {
    const client = new Client()
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      fn()
    }
    client.on('ready', () => finish(() => resolve(client)))
    client.on('error', (err) => finish(() => reject(err)))
    client.on('close', () => {
      if (!settled) finish(() => reject(new Error('SSH 连接已关闭')))
    })
    const cfg = buildConnectConfig(server)
    ;(cfg as Record<string, unknown>).sock = sock
    delete cfg.host
    delete cfg.port
    ;(cfg as Record<string, unknown>).hostHash = null
    ;(cfg as ConnectConfig & { hostVerifier?: (key: Buffer) => boolean }).hostVerifier = (
      keyBuf: Buffer
    ) => verifyHost(server, port, keyBuf)
    try {
      client.connect(cfg)
    } catch (err) {
      finish(() => reject(err instanceof Error ? err : new Error(String(err))))
    }
  })
}

/** Shared known-hosts verification used by pooled and dedicated connections. */
function verifyHost(server: Server, port: number, keyBuf: Buffer): boolean {
  try {
    const { keyType, fingerprint } = fingerprintFromRawKey(keyBuf)
    const username = server.username?.trim() || undefined
    const entries = knownHostsFor(server.host, port)
    const decision = decideHostKey(entries, { host: server.host, port, username }, { keyType, fingerprint })

    if (decision.action === 'accept') return true
    if (decision.action === 'store') {
      trustHost({ host: server.host, port, username, keyType, fingerprint })
      return true
    }
    if (decision.action === 'upgrade' && username) {
      upgradeKnownHost(decision.entry, username)
      return true
    }
    // 指纹不匹配绝不自动覆盖：可能是服务器换 key，也可能是中间人。
    // 用户需在「设置 → 安全」删除该账号记录后重新信任。
    void import('./logger').then(({ log }) =>
      log('host key mismatch — rejected', server.host, {
        username: username ?? '(legacy)',
        stored: decision.action === 'reject' ? decision.stored?.fingerprint : undefined,
        got: fingerprint,
        keyType
      })
    )
    return false
  } catch (err) {
    void import('./logger').then(({ log }) => log('hostVerifier error', err))
    return false
  }
}

/** TCP dial with multiple strategies — Electron main net can be picky on multi-NIC hosts */
function tryTcpOnce(opts: {
  host: string
  port: number
  family?: number
  localAddress?: string
  timeoutMs?: number
}): Promise<import('net').Socket> {
  return new Promise((resolve, reject) => {
    void import('net').then(({ connect }) => {
      const sock = connect({
        host: opts.host,
        port: opts.port,
        ...(opts.family ? { family: opts.family } : {}),
        ...(opts.localAddress ? { localAddress: opts.localAddress } : {})
      })
      sock.setTimeout(opts.timeoutMs ?? 8000)
      sock.once('connect', () => {
        sock.setTimeout(0)
        resolve(sock)
      })
      sock.once('timeout', () => {
        sock.destroy()
        reject(new Error(`TCP 连接超时 ${opts.host}:${opts.port}`))
      })
      sock.once('error', (err) => {
        sock.destroy()
        reject(err)
      })
    })
  })
}

async function tcpDial(host: string, port: number, timeoutMs = 8000): Promise<import('net').Socket> {
  const os = await import('os')
  const localIPv4s: { addr: string; internal: boolean }[] = []
  try {
    const ifaces = os.networkInterfaces()
    for (const list of Object.values(ifaces)) {
      for (const ni of list || []) {
        const fam = String(ni.family)
        if (fam === 'IPv4' || fam === '4') {
          localIPv4s.push({ addr: ni.address, internal: !!ni.internal })
        }
      }
    }
  } catch {
    /* ignore */
  }

  // Prefer a local address in the same /24 as the target (LAN),
  // so we do NOT send LAN traffic through VPN tunnels (e.g. 10.8.0.4).
  const targetOctets = host.split('.').map(Number)
  const sameSubnet: string[] = []
  const otherExternal: string[] = []
  if (targetOctets.length === 4 && targetOctets.every((n) => Number.isFinite(n))) {
    for (const { addr, internal } of localIPv4s) {
      if (internal) continue
      const o = addr.split('.').map(Number)
      if (o[0] === targetOctets[0] && o[1] === targetOctets[1] && o[2] === targetOctets[2]) {
        sameSubnet.push(addr)
      } else {
        otherExternal.push(addr)
      }
    }
  }

  const strategies: {
    host: string
    port: number
    family?: number
    localAddress?: string
    timeoutMs: number
  }[] = []

  // 1) Bind to same-subnet LAN IP first
  for (const addr of sameSubnet) {
    strategies.push({ host, port, family: 4, localAddress: addr, timeoutMs })
  }
  // 2) Default IPv4 dial (OS picks route)
  strategies.push({ host, port, family: 4, timeoutMs })
  strategies.push({ host, port, timeoutMs })
  // 3) Last resort: other NICs
  for (const addr of otherExternal) {
    strategies.push({ host, port, family: 4, localAddress: addr, timeoutMs })
  }

  let lastErr: unknown = new Error(`TCP 连接失败 ${host}:${port}`)
  const attemptLogs: string[] = []
  for (const s of strategies) {
    try {
      return await tryTcpOnce(s)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      attemptLogs.push(`${s.localAddress || 'default'}: ${msg}`)
      lastErr = err
    }
  }
  // Fallback: system `nc` (bypasses Electron/Node dial quirks / VPN routing)
  try {
    const sock = await tcpViaNc(host, port)
    void import('./logger').then(({ log }) => log('tcpDial nc fallback OK', host, port))
    return sock
  } catch (err) {
    attemptLogs.push(`nc: ${err instanceof Error ? err.message : String(err)}`)
  }
  void import('./logger').then(({ log }) =>
    log('tcpDial all strategies failed', host, port, {
      sameSubnet,
      otherExternal,
      attempts: attemptLogs,
      err: lastErr instanceof Error ? lastErr.message : String(lastErr)
    })
  )
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
}

/**
 * Open a TCP connection to host:port using system `nc`, wrapping the
 * child process stdio as a duplex stream that ssh2 can use as `sock`.
 */
async function tcpViaNc(host: string, port: number): Promise<import('net').Socket> {
  const { spawn } = await import('child_process')
  const { Duplex } = await import('stream')
  const os = await import('os')

  // Prefer binding same-subnet source when possible
  const ifaces = os.networkInterfaces()
  const targetOctets = host.split('.').map(Number)
  let bindAddr: string | undefined
  for (const list of Object.values(ifaces)) {
    for (const ni of list || []) {
      if (String(ni.family) !== 'IPv4' && String(ni.family) !== '4') continue
      const o = ni.address.split('.').map(Number)
      if (
        targetOctets.length === 4 &&
        o[0] === targetOctets[0] &&
        o[1] === targetOctets[1] &&
        o[2] === targetOctets[2]
      ) {
        bindAddr = ni.address
        break
      }
    }
    if (bindAddr) break
  }

  const args = bindAddr
    ? ['-s', bindAddr, '-w', '8', host, String(port)]
    : ['-w', '8', host, String(port)]

  return new Promise((resolve, reject) => {
    const proc = spawn('nc', args, { stdio: ['pipe', 'pipe', 'pipe'] })
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        proc.kill()
      } catch {
        /* ignore */
      }
      reject(new Error(`nc 连接超时 ${host}:${port}`))
    }, 8000)

    class NcSocket extends Duplex {
      procRef = proc
      localAddress = bindAddr || '0.0.0.0'
      localPort = 0
      remoteAddress = host
      remotePort = port
      _read() {}
      _write(chunk: Buffer | string, _enc: BufferEncoding, cb: (e?: Error | null) => void) {
        if (proc.stdin.destroyed) {
          cb(new Error('nc stdin closed'))
          return
        }
        proc.stdin.write(chunk as Buffer, cb)
      }
      setTimeout(_ms: number, cb?: () => void) {
        cb?.()
        return this
      }
      setNoDelay() {
        return this
      }
      setKeepAlive() {
        return this
      }
      ref() {
        return this
      }
      unref() {
        return this
      }
      destroy(err?: Error) {
        try {
          proc.kill()
        } catch {
          /* ignore */
        }
        return super.destroy(err)
      }
    }

    const sock = new NcSocket()

    proc.stdout.on('data', (d: Buffer) => {
      if (!settled) {
        // First stdout byte implies TCP + SSH banner is flowing
        settled = true
        clearTimeout(timer)
        sock.push(d)
        resolve(sock as unknown as import('net').Socket)
      } else {
        sock.push(d)
      }
    })
    proc.stderr.on('data', (d: Buffer) => {
      const msg = d.toString().trim()
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(new Error(msg || 'nc failed'))
      }
    })
    proc.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })
    proc.on('close', (code) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(new Error(`nc 退出码 ${code}`))
      } else {
        sock.push(null)
      }
    })
  })
}

/**
 * 在池化 SSH 连接上执行一条命令（df、md5sum 等）。
 * 注意：ForceCommand internal-sftp 的账号会拒绝 exec，调用方必须把
 * 这里的异常当作「能力不可用」降级处理，而不是致命错误。
 */
export async function sshExec(
  server: Server,
  command: string,
  timeoutMs = 15_000
): Promise<{ code: number; stdout: string; stderr: string }> {
  const entry = await getSshClient(server)
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error(`命令执行超时 (${Math.round(timeoutMs / 1000)}s)`))
    }, timeoutMs)
    entry.client.exec(command, (err, stream) => {
      if (err) {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(err)
        return
      }
      let stdout = ''
      let stderr = ''
      stream.on('data', (d: Buffer) => {
        stdout += d.toString('utf8')
      })
      ;(stream as unknown as { stderr?: { on: (ev: string, cb: (d: Buffer) => void) => void } }).stderr?.on(
        'data',
        (d: Buffer) => {
          stderr += d.toString('utf8')
        }
      )
      stream.on('error', (e: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(e)
      })
      stream.on('close', (code: number | null) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ code: code ?? 0, stdout, stderr })
      })
    })
  })
}

export async function getSftp(server: Server): Promise<SFTPWrapper> {
  const key = poolKey(server)
  const pending = inflightSftp.get(key)
  if (pending) return pending

  const promise = (async (): Promise<SFTPWrapper> => {
    const entry = await getSshClient(server)
    const now = Date.now()
    if (entry.sftp && now - entry.sftpLastUsed < 300_000 && isSocketAlive(entry.client)) {
      entry.sftpLastUsed = now
      return entry.sftp
    }

    const openSftp = (e: PoolEntry) =>
      new Promise<SFTPWrapper>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('SFTP subsystem 超时 (25s)')), 25_000)
        e.client.sftp((err, sftp) => {
          clearTimeout(timer)
          if (err) reject(err)
          else resolve(sftp)
        })
      })

    try {
      const sftp = await openSftp(entry)
      entry.sftp = sftp
      entry.sftpLastUsed = Date.now()
      return sftp
    } catch (err) {
      // One retry on a fresh connection (handles half-dead pool entries).
      // Route through getSshClient so the retry shares inflightConnect dedup —
      // calling connectSsh directly could race a concurrent connect and leak a client.
      destroyEntry(key, entry)
      const e2 = await getSshClient(server)
      const sftp2 = await openSftp(e2)
      e2.sftp = sftp2
      e2.sftpLastUsed = Date.now()
      return sftp2
    }
  })()

  inflightSftp.set(key, promise)
  try {
    return await promise
  } finally {
    inflightSftp.delete(key)
  }
}

function destroyEntry(key: string, entry: PoolEntry): void {
  try {
    entry.client.end()
  } catch {
    /* ignore */
  }
  try {
    entry.client.destroy?.()
  } catch {
    /* ignore */
  }
  // 目标连接销毁时跳板客户端必须一并释放
  if (entry.jumpClient) {
    try {
      entry.jumpClient.end()
    } catch {
      /* ignore */
    }
  }
  if (pool.get(key) === entry) pool.delete(key)
}

/** 强制下一次 getSftp() 建立全新连接（传输瞬时错误重试前调用）。 */
export function invalidateSftp(server: Server): void {
  const key = poolKey(server)
  const entry = pool.get(key)
  if (entry) destroyEntry(key, entry)
}

export function removePoolByServerId(serverId: string): void {
  for (const [key, entry] of pool) {
    if (entry.serverId === serverId) destroyEntry(key, entry)
  }
}

/** 跳板服务器凭据/配置变更后，关闭所有经它建立的目标连接（下次按新凭据重连） */
export async function invalidateJumpEntries(jumpServerId: string): Promise<number> {
  let closed = 0
  for (const [key, entry] of [...pool.entries()]) {
    if (entry.jumpServerId !== jumpServerId) continue
    pool.delete(key)
    closed++
    try {
      entry.client.end()
    } catch {
      /* ignore */
    }
    if (entry.jumpClient) {
      try {
        entry.jumpClient.end()
      } catch {
        /* ignore */
      }
    }
  }
  return closed
}

export function destroyAllPools(): void {
  for (const [key, entry] of pool) destroyEntry(key, entry)
}

export async function testConnection(server: Server, jump?: Server): Promise<TestConnectionResult> {
  if (server.protocol === 'telnet' || server.protocol === 'rlogin') {
    const port = resolvePort(server)
    try {
      let sock: import('net').Socket
      if (server.proxy && server.proxy.kind !== 'none' && server.proxy.host) {
        sock = await connectViaProxy(server, server.host, port)
      } else {
        const net = await import('net')
        sock = await new Promise((resolve, reject) => {
          const s = net.connect({ host: server.host, port })
          s.setTimeout(15000)
          s.once('connect', () => {
            s.setTimeout(0)
            resolve(s)
          })
          s.once('timeout', () => {
            s.destroy()
            reject(new Error('连接超时'))
          })
          s.once('error', reject)
        })
      }
      sock.destroy()
      return { success: true, message: `TCP 已连通 ${server.host}:${port}`, fingerprint: null }
    } catch (err) {
      return { success: false, message: err instanceof Error ? err.message : String(err), fingerprint: null }
    }
  }

  // 测试连接用一次性 key 避免污染/复用连接池条目；
  // 但必须把原始 server（含真实 id）传给 connectSsh，
  // 否则 usableJump 的「跳板不能指向自身」比较会被改写的 id 击穿。
  const testKey = poolKey({ ...server, id: `__test__${Date.now()}` })
  try {
    const entry = await connectSsh(server, testKey, jump)
    const fingerprint = findKnownHost(server.host, resolvePort(server), server.username)?.fingerprint
    try {
      entry.client.end()
    } catch {
      /* ignore */
    }
    if (entry.jumpClient) {
      // 测试连接用完即走：跳板客户端同样释放
      try {
        entry.jumpClient.end()
      } catch {
        /* ignore */
      }
    }
    pool.delete(testKey)
    return {
      success: true,
      message: `已连接 ${server.username}@${server.host}:${resolvePort(server)}`,
      fingerprint: fingerprint ?? null
    }
  } catch (err) {
    return {
      success: false,
      message: err instanceof Error ? err.message : String(err),
      fingerprint: null
    }
  }
}

export { resolvePort }
