import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Server, ServerGroup } from '@/types'

interface ServerState {
  groups: ServerGroup[]
  servers: Server[]
  addServer: (server: Server) => void
  updateServer: (server: Server) => void
  removeServer: (id: string) => void
  moveServer: (id: string, targetGroupId: string | null, beforeIndex?: number) => void
  addGroup: (name: string) => string
  renameGroup: (id: string, name: string) => void
  removeGroup: (id: string) => void
  toggleGroup: (id: string) => void
  setAlias: (id: string, alias: string) => void
  mergeImport: (data: { groups: ServerGroup[]; servers: Server[] }) => { groups: number; servers: number }
  resetAll: () => void
}

export const useServerStore = create<ServerState>()(
  persist(
    (set, get) => ({
      groups: [],
      servers: [],
      addServer: (server) => set((s) => ({ servers: [...s.servers, server] })),
      updateServer: (server) =>
        set((s) => ({ servers: s.servers.map((x) => (x.id === server.id ? server : x)) })),
      removeServer: (id) => set((s) => ({ servers: s.servers.filter((x) => x.id !== id) })),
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
      resetAll: () => set({ groups: [], servers: [] })
    }),
    { name: 'shelflux:server-data' }
  )
)

export function serverDisplayTitle(s: Server): string {
  if (s.alias && s.alias.trim()) return s.alias.trim()
  return `${s.username || 'user'}@${s.host}`
}

export function serverDisplaySub(s: Server): string {
  const port = s.port && s.port > 0 ? s.port : undefined
  return port ? `${s.host}:${port}` : `${s.host} · 默认`
}

/**
 * 按 jumpServerId 解析跳板服务器完整对象（凭据只存在渲染端，主进程无法自查）。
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
