import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type {
  CredentialMigrationEntry,
  CredentialMigrationResult,
  Server,
  ServerGroup
} from '@/types'
import { api } from '@/lib/ipc'
import { inferLegacyAuthMode } from '@/lib/server-auth'
import { moveGroupRelative } from '@/lib/group-order'

interface ServerState {
  groups: ServerGroup[]
  servers: Server[]
  addServer: (server: Server) => void
  updateServer: (server: Server) => void
  removeServer: (id: string) => Promise<void>
  moveServer: (id: string, targetGroupId: string | null, beforeIndex?: number) => void
  addGroup: (name: string) => string
  moveGroup: (id: string, targetGroupId: string, before: boolean) => void
  renameGroup: (id: string, name: string) => void
  removeGroup: (id: string) => void
  toggleGroup: (id: string) => void
  setAlias: (id: string, alias: string) => void
  mergeImport: (data: { groups: ServerGroup[]; servers: Server[] }) => { groups: number; servers: number }
  resetAll: () => Promise<void>
}

/** 持久化与内存中的服务器元数据绝不能携带秘密字段。 */
export function sanitizeServerForStorage(server: Server): Server {
  const {
    password: _password,
    privateKey: _privateKey,
    passphrase: _passphrase,
    proxy,
    ...metadata
  } = server
  if (!proxy) return metadata
  const { password: _proxyPassword, ...safeProxy } = proxy
  return { ...metadata, proxy: safeProxy }
}

/** 从旧版 localStorage 数据提取需要迁移的明文凭据（纯函数，便于单测）。 */
export function extractLegacyCredentialEntries(raw: unknown): CredentialMigrationEntry[] {
  const root = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  const state = root?.state && typeof root.state === 'object' ? (root.state as Record<string, unknown>) : null
  const servers = Array.isArray(state?.servers) ? state?.servers : Array.isArray(raw) ? raw : []
  const result: CredentialMigrationEntry[] = []
  for (const item of servers) {
    if (!item || typeof item !== 'object') continue
    const s = item as Record<string, unknown>
    if (typeof s.id !== 'string' || !s.id) continue
    const proxy = s.proxy && typeof s.proxy === 'object' ? (s.proxy as Record<string, unknown>) : null
    const entry: CredentialMigrationEntry = { id: s.id }
    if (typeof s.password === 'string' && s.password.length) entry.password = s.password
    if (typeof s.privateKey === 'string' && s.privateKey.length) entry.privateKey = s.privateKey
    if (typeof s.passphrase === 'string' && s.passphrase.length) entry.passphrase = s.passphrase
    if (proxy && typeof proxy.password === 'string' && proxy.password.length) {
      entry.proxyPassword = proxy.password
    }
    if (
      entry.password !== undefined ||
      entry.privateKey !== undefined ||
      entry.passphrase !== undefined ||
      entry.proxyPassword !== undefined
    ) {
      result.push(entry)
    }
  }
  return result
}

let legacyMigrationBlocked = false
let legacyMigrationDone = false
// 迁移完成前不能由 persist 主动抹掉旧版 localStorage 中的明文，否则安全存储不可用时
// 会导致唯一一份凭据被静默覆盖。新版本正常保存的 Server 对象本身已不含秘密字段。
let legacyMigrationPending = true

function persistableServers(servers: Server[]): Server[] {
  return legacyMigrationBlocked || legacyMigrationPending
    ? servers
    : servers.map(sanitizeServerForStorage)
}

export const useServerStore = create<ServerState>()(
  persist(
    (set, get) => ({
      groups: [],
      servers: [],
      addServer: (server) => set((s) => ({ servers: [...s.servers, server] })),
      updateServer: (server) =>
        set((s) => ({ servers: s.servers.map((x) => (x.id === server.id ? server : x)) })),
      removeServer: async (id) => {
        await api.credentialsDelete(id)
        if (legacyMigrationBlocked) legacyMigrationBlocked = false
        set((s) => ({ servers: s.servers.filter((x) => x.id !== id) }))
      },
      moveServer: (id, targetGroupId, beforeIndex) =>
        set((s) => {
          const server = s.servers.find((x) => x.id === id)
          if (!server) return s
          const others = s.servers.filter((x) => x.id !== id)
          const inGroup = others.filter((x) => (x.groupId ?? null) === (targetGroupId ?? null))
          const rest = others.filter((x) => (x.groupId ?? null) !== (targetGroupId ?? null))
          const updated = { ...server, groupId: targetGroupId ?? null }
          const idx = beforeIndex === undefined ? inGroup.length : Math.max(0, Math.min(beforeIndex, inGroup.length))
          inGroup.splice(idx, 0, updated)
          // Keep original relative order of non-moved items is lost if we only put group items; rebuild:
          // Simpler: rebuild servers as rest preserving their order, then we need group order only.
          // Keep it simple: put all servers with others order, replacing moved one.
          const newServers: Server[] = []
          const groupIds = new Set(inGroup.map((x) => x.id))
          let inserted = false
          // Preserve original order of `others`, but insert moved server at group-relative position among group members
          for (const x of others) {
            if ((x.groupId ?? null) === (targetGroupId ?? null)) {
              if (!inserted) {
                // insert all group members in the new order at first group member position
                newServers.push(...inGroup)
                inserted = true
              }
              // skip individual, already pushed
            } else {
              newServers.push(x)
            }
          }
          if (!inserted) newServers.push(...inGroup)
          void groupIds
          return { servers: newServers }
        }),
      addGroup: (name) => {
        const id = crypto.randomUUID()
        set((s) => ({
          groups: [...s.groups, { id, name: name.trim() || '新分组', collapsed: false }]
        }))
        return id
      },
      moveGroup: (id, targetGroupId, before) =>
        set((s) => {
          const groups = moveGroupRelative(s.groups, id, targetGroupId, before)
          return groups === s.groups ? s : { groups }
        }),
      renameGroup: (id, name) =>
        set((s) => ({
          groups: s.groups.map((g) => (g.id === id ? { ...g, name: name.trim() || g.name } : g))
        })),
      removeGroup: (id) =>
        set((s) => ({
          groups: s.groups.filter((g) => g.id !== id),
          servers: s.servers.map((sv) => (sv.groupId === id ? { ...sv, groupId: null } : sv))
        })),
      toggleGroup: (id) =>
        set((s) => {
          const target = s.groups.find((g) => g.id === id)
          if (!target) return s
          return {
            groups: s.groups.map((g) =>
              g.id === id ? { ...g, collapsed: !target.collapsed } : g
            )
          }
        }),
      setAlias: (id, alias) =>
        set((s) => ({
          servers: s.servers.map((x) => (x.id === id ? { ...x, alias: alias.trim() || undefined } : x))
        })),
      mergeImport: (data) => {
        const state = get()
        const existingGroupIds = new Set(state.groups.map((g) => g.id))
        const existingServerIds = new Set(state.servers.map((s) => s.id))
        const newGroups = data.groups.filter((g) => !existingGroupIds.has(g.id))
        const newServers = data.servers.filter((s) => !existingServerIds.has(s.id))
        set({
          groups: [...state.groups, ...newGroups],
          servers: [...state.servers, ...newServers]
        })
        return { groups: newGroups.length, servers: newServers.length }
      },
      resetAll: async () => {
        await api.credentialsClearAll()
        legacyMigrationBlocked = false
        legacyMigrationPending = false
        set({ groups: [], servers: [] })
      }
    }),
    {
      name: 'shelflux:server-data',
      partialize: (state) => ({
        groups: state.groups,
        servers: persistableServers(state.servers)
      })
    }
  )
)

/**
 * 启动时迁移旧版本渲染层中的明文凭据到主进程加密库。
 * 只有迁移明确成功后才从内存与 localStorage 移除明文；失败时保留并返回错误供 UI 提示。
 */
export async function migrateLegacyServerCredentials(): Promise<CredentialMigrationResult> {
  if (legacyMigrationDone) return { ok: true, migrated: 0 }
  if (typeof window === 'undefined' || !window.localStorage) {
    legacyMigrationPending = false
    legacyMigrationDone = true
    return { ok: true, migrated: 0 }
  }
  const rawText = window.localStorage.getItem('shelflux:server-data')
  if (!rawText) {
    legacyMigrationPending = false
    legacyMigrationDone = true
    return { ok: true, migrated: 0 }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    legacyMigrationBlocked = false
    legacyMigrationPending = false
    legacyMigrationDone = true
    return { ok: true, migrated: 0 }
  }
  const entries = extractLegacyCredentialEntries(parsed)
  if (!entries.length) {
    legacyMigrationBlocked = false
    legacyMigrationPending = false
    legacyMigrationDone = true
    useServerStore.setState((s) => ({ servers: s.servers.map(sanitizeServerForStorage) }))
    return { ok: true, migrated: 0 }
  }
  try {
    const result = await api.credentialsMigrateLegacy(entries)
    if (!result.ok) {
      legacyMigrationBlocked = true
      legacyMigrationPending = false
      return result
    }
    legacyMigrationBlocked = false
    legacyMigrationPending = false
    legacyMigrationDone = true
    // setState 会触发 persist 重新写入已去除明文的元数据。
    useServerStore.setState((s) => ({ servers: s.servers.map(sanitizeServerForStorage) }))
    return result
  } catch (err) {
    legacyMigrationBlocked = true
    legacyMigrationPending = false
    return {
      ok: false,
      migrated: 0,
      message: err instanceof Error ? err.message : '凭据迁移失败'
    }
  }
}

/**
 * 旧版本服务器没有 authMode。迁移完明文凭据后，读取一次安全存储标志，
 * 为每条 SSH/SFTP 配置写入明确的认证模式；之后主进程不再凭秘密字段猜测模式。
 */
export async function migrateServerAuthModes(): Promise<void> {
  const missing = useServerStore
    .getState()
    .servers.filter(
      (s) => (s.protocol === 'ssh' || s.protocol === 'sftp') && !s.authMode
    )
  if (!missing.length) return

  const resolved = new Map<string, 'password' | 'key'>()
  for (let i = 0; i < missing.length; i += 16) {
    const batch = missing.slice(i, i + 16)
    await Promise.all(
      batch.map(async (server) => {
        try {
          const flags = await api.credentialsFlags(server.id)
          const inferred = inferLegacyAuthMode(flags)
          if (inferred) resolved.set(server.id, inferred)
        } catch {
          /* 单条读取失败不阻止其他配置迁移，也不写入猜测值 */
        }
      })
    )
  }
  if (!resolved.size) return
  useServerStore.setState((state) => ({
    servers: state.servers.map((server) => {
      const mode = resolved.get(server.id)
      return mode && !server.authMode ? { ...server, authMode: mode } : server
    })
  }))
}

export function serverDisplayTitle(s: Server): string {
  if (s.alias && s.alias.trim()) return s.alias.trim()
  return `${s.username || 'user'}@${s.host}`
}

export function serverDisplaySub(s: Server): string {
  const port = s.port && s.port > 0 ? s.port : undefined
  return port ? `${s.host}:${port}` : `${s.host} · 默认`
}

/**
 * 按 jumpServerId 解析跳板服务器元数据（主进程按 id 注入各自的安全凭据）。
 * 返回 { jump } 或 { error }；未配置跳板返回 null。
 */
export function resolveJumpServer(
  servers: Server[],
  server: Server
): { jump: Server } | { error: string } | null {
  if (!server.jumpServerId) return null
  if (server.jumpServerId === server.id) return { error: '跳板服务器不能指向自身' }
  const jump = servers.find((s) => s.id === server.jumpServerId)
  if (!jump) return { error: '跳板服务器不存在或已被删除，请重新选择' }
  return { jump }
}
