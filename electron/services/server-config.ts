import type {
  CredentialPatch,
  ForwardKind,
  Protocol,
  ProxyConfig,
  ProxyKind,
  Server,
  ServerGroup,
  ServerTunnel
} from '../../src/types'

const PROTOCOLS = new Set<Protocol>(['ssh', 'sftp', 'telnet', 'rlogin'])
const PROXY_KINDS = new Set<ProxyKind>(['none', 'http', 'socks5'])
const FORWARD_KINDS = new Set<ForwardKind>(['local', 'remote', 'dynamic'])
const RESERVED_IDS = new Set(['__proto__', 'prototype', 'constructor'])

export interface ExportPayload {
  version: 1
  exportedAt: string
  groups: ServerGroup[]
  servers: Server[]
}

export interface PreparedImport {
  groups: ServerGroup[]
  servers: Server[]
  credentials: Array<{ id: string; secrets: CredentialPatch }>
}

function obj(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}

function rawText(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.length <= max ? value : undefined
}

export function isSafeEntityId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    !RESERVED_IDS.has(value) &&
    !/[\u0000-\u001f\u007f]/.test(value)
  )
}

function portNumber(value: unknown, allowZero: boolean): number | undefined {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(n)) return undefined
  if (n < (allowZero ? 0 : 1) || n > 65535) return undefined
  return n
}

function sanitizeProxy(raw: unknown): ProxyConfig | undefined {
  const p = obj(raw)
  if (!p) return undefined
  const kind = typeof p.kind === 'string' && PROXY_KINDS.has(p.kind as ProxyKind)
    ? (p.kind as ProxyKind)
    : 'none'
  if (kind === 'none') return { kind: 'none', host: '', port: 1080 }
  const host = text(p.host, 255)
  const port = portNumber(p.port, false)
  if (!host || !port) return undefined
  const username = rawText(p.username, 256)
  return {
    kind,
    host,
    port,
    ...(username ? { username } : {})
  }
}

function sanitizeTunnel(raw: unknown): ServerTunnel | null {
  const t = obj(raw)
  if (!t || !isSafeEntityId(t.id)) return null
  const kind = typeof t.kind === 'string' && FORWARD_KINDS.has(t.kind as ForwardKind)
    ? (t.kind as ForwardKind)
    : null
  if (!kind) return null
  const bindPort = portNumber(t.bindPort, true)
  const destPort = portNumber(t.destPort, true)
  if (bindPort === undefined || destPort === undefined) return null
  const name = text(t.name, 120) || '隧道'
  const bindAddr = text(t.bindAddr, 255) || '127.0.0.1'
  const destHost = text(t.destHost, 255) || (kind === 'dynamic' ? '' : '127.0.0.1')
  return {
    id: t.id,
    name,
    kind,
    bindAddr,
    bindPort,
    destHost,
    destPort,
    ...(t.autoStart === true ? { autoStart: true } : {}),
    ...(t.mode === 'manual' || t.mode === 'session' ? { mode: t.mode } : {})
  }
}

/** 服务器元数据白名单清洗；任何秘密字段都不会进入返回值。 */
export function sanitizeServerMetadata(
  raw: unknown,
  opts: { allowedGroupIds?: Set<string>; allowedJumpIds?: Set<string> } = {}
): Server | null {
  const s = obj(raw)
  if (!s || !isSafeEntityId(s.id)) return null
  const protocol = typeof s.protocol === 'string' && PROTOCOLS.has(s.protocol as Protocol)
    ? (s.protocol as Protocol)
    : null
  const host = text(s.host, 255)
  if (!protocol || !host) return null
  const port = portNumber(s.port, true) ?? 0
  const username = rawText(s.username, 128)?.trim() ?? ''
  const alias = text(s.alias, 200)
  const defaultLocalPath = text(s.defaultLocalPath, 2048)
  const defaultRemotePath = text(s.defaultRemotePath, 2048)
  const groupId =
    isSafeEntityId(s.groupId) && (!opts.allowedGroupIds || opts.allowedGroupIds.has(s.groupId))
      ? s.groupId
      : null
  const jumpServerId =
    isSafeEntityId(s.jumpServerId) && (!opts.allowedJumpIds || opts.allowedJumpIds.has(s.jumpServerId))
      ? s.jumpServerId
      : undefined
  const tunnels = Array.isArray(s.tunnels)
    ? s.tunnels.slice(0, 100).map(sanitizeTunnel).filter((t): t is ServerTunnel => !!t)
    : undefined
  const proxy = sanitizeProxy(s.proxy)
  const authMode = s.authMode === 'key' || s.authMode === 'password' ? s.authMode : undefined

  return {
    id: s.id,
    protocol,
    host,
    port,
    username,
    ...(authMode ? { authMode } : {}),
    ...(alias ? { alias } : {}),
    ...(defaultLocalPath ? { defaultLocalPath } : {}),
    ...(defaultRemotePath ? { defaultRemotePath } : {}),
    groupId,
    ...(proxy ? { proxy } : {}),
    ...(tunnels?.length ? { tunnels } : {}),
    ...(jumpServerId ? { jumpServerId } : {}),
    ...(s.agentForwarding === true ? { agentForwarding: true } : {})
  }
}

export function sanitizeGroups(raw: unknown, allowedIds?: Set<string>): ServerGroup[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const result: ServerGroup[] = []
  for (const item of raw.slice(0, 1000)) {
    const g = obj(item)
    if (!g || !isSafeEntityId(g.id) || seen.has(g.id)) continue
    if (allowedIds && !allowedIds.has(g.id)) continue
    const name = text(g.name, 100) || '未命名分组'
    seen.add(g.id)
    result.push({ id: g.id, name, collapsed: g.collapsed === true })
  }
  return result
}

export function extractServerSecrets(raw: unknown): CredentialPatch {
  const s = obj(raw)
  if (!s) return {}
  const proxy = obj(s.proxy)
  const patch: CredentialPatch = {}
  if (typeof s.password === 'string' && s.password.length) patch.password = s.password
  if (typeof s.privateKey === 'string' && s.privateKey.length) patch.privateKey = s.privateKey
  if (typeof s.passphrase === 'string' && s.passphrase.length) patch.passphrase = s.passphrase
  if (proxy && typeof proxy.password === 'string' && proxy.password.length) {
    patch.proxyPassword = proxy.password
  }
  return patch
}

export function attachSecrets(server: Server, secrets: CredentialPatch): Server {
  const next: Server = {
    ...server,
    proxy: server.proxy ? { ...server.proxy } : undefined
  }
  if (typeof secrets.password === 'string') next.password = secrets.password
  if (typeof secrets.privateKey === 'string') next.privateKey = secrets.privateKey
  if (typeof secrets.passphrase === 'string') next.passphrase = secrets.passphrase
  if (next.proxy && typeof secrets.proxyPassword === 'string') {
    next.proxy.password = secrets.proxyPassword
  }
  return next
}

/** 导出/导入时只保留当前认证模式真正会用到的秘密，避免陈旧凭据随文件泄露。 */
export function filterSecretsForServer(server: Server, secrets: CredentialPatch): CredentialPatch {
  const out: CredentialPatch = {}
  if (server.authMode === 'password' && typeof secrets.password === 'string') {
    out.password = secrets.password
  }
  if (server.authMode === 'key') {
    if (typeof secrets.privateKey === 'string') out.privateKey = secrets.privateKey
    if (typeof secrets.passphrase === 'string') out.passphrase = secrets.passphrase
  }
  if (
    server.proxy &&
    server.proxy.kind !== 'none' &&
    server.proxy.host &&
    typeof secrets.proxyPassword === 'string'
  ) {
    out.proxyPassword = secrets.proxyPassword
  }
  return out
}

export function buildExportPayload(
  groupsRaw: unknown,
  serversRaw: unknown,
  includeSecrets: boolean,
  secretLookup: (id: string) => CredentialPatch
): ExportPayload {
  const groups = sanitizeGroups(groupsRaw)
  const allowedGroups = new Set(groups.map((g) => g.id))
  const rawServers = Array.isArray(serversRaw) ? serversRaw : []
  const allowedJumps = new Set(
    rawServers.map((s) => obj(s)?.id).filter((id): id is string => isSafeEntityId(id))
  )
  const servers: Server[] = []
  for (const raw of rawServers.slice(0, 100000)) {
    const server = sanitizeServerMetadata(raw, { allowedGroupIds: allowedGroups, allowedJumpIds: allowedJumps })
    if (!server) continue
    servers.push(
      includeSecrets
        ? attachSecrets(server, filterSecretsForServer(server, secretLookup(server.id)))
        : server
    )
  }
  return { version: 1, exportedAt: new Date().toISOString(), groups, servers }
}

export function prepareImport(
  raw: unknown,
  existingGroupIds: Set<string>,
  existingServerIds: Set<string>
): PreparedImport {
  const root = obj(raw)
  if (!root) throw new Error('导入文件格式错误')
  if (root.version !== 1) throw new Error('不支持的导入文件版本')
  if (!Array.isArray(root.groups) || !Array.isArray(root.servers)) {
    throw new Error('导入文件格式错误')
  }

  const groups = sanitizeGroups(root.groups).filter((g) => !existingGroupIds.has(g.id))
  const groupIds = new Set([...existingGroupIds, ...groups.map((g) => g.id)])
  const seenServerIds = new Set(existingServerIds)
  const rawServers: unknown[] = []
  for (const item of root.servers.slice(0, 100000)) {
    const id = obj(item)?.id
    if (!isSafeEntityId(id) || seenServerIds.has(id)) continue
    seenServerIds.add(id)
    rawServers.push(item)
  }
  const allowedJumps = new Set(seenServerIds)
  const servers: Server[] = []
  const credentials: PreparedImport['credentials'] = []
  for (const item of rawServers) {
    let server = sanitizeServerMetadata(item, { allowedGroupIds: groupIds, allowedJumpIds: allowedJumps })
    if (!server) continue
    const rawSecrets = extractServerSecrets(item)
    // 兼容没有 authMode 的旧导出文件：仅在凭据唯一时推断模式。
    if (!server.authMode) {
      const hasKey = typeof rawSecrets.privateKey === 'string' && rawSecrets.privateKey.length > 0
      const hasPassword =
        typeof rawSecrets.password === 'string' && rawSecrets.password.length > 0
      if (hasKey && hasPassword) {
        const label = server.alias || server.host
        throw new Error(
          `服务器「${label}」同时包含密码与私钥，无法判断认证方式。请在原客户端明确选择认证方式后重新导出，或移除其中一种凭据再导入。`
        )
      }
      if (hasKey) server = { ...server, authMode: 'key' }
      else if (hasPassword) server = { ...server, authMode: 'password' }
    }
    servers.push(server)
    const secrets = filterSecretsForServer(server, rawSecrets)
    if (Object.keys(secrets).length) credentials.push({ id: server.id, secrets })
  }
  return { groups, servers, credentials }
}
