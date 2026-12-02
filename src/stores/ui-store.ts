import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Bookmark, ForwardRuntime, Server } from '@/types'
import { moveBookmark, renameBookmark } from '@/lib/bookmarks'

interface BookmarkState {
  bookmarks: Record<string, Bookmark[]>
  add: (serverId: string, bm: Omit<Bookmark, 'id'>) => boolean
  remove: (serverId: string, id: string) => void
  rename: (serverId: string, id: string, name: string) => void
  move: (serverId: string, id: string, dir: -1 | 1) => void
  jump: (serverId: string, id: string) => Bookmark | undefined
}

export const useBookmarkStore = create<BookmarkState>()(
  persist(
    (set, get) => ({
      bookmarks: {},
      add: (serverId, bm) => {
        const list = get().bookmarks[serverId] || []
        if (list.some((b) => b.side === bm.side && b.path === bm.path)) return false
        const next = [...list, { ...bm, id: crypto.randomUUID() }]
        set((s) => ({ bookmarks: { ...s.bookmarks, [serverId]: next } }))
        return true
      },
      remove: (serverId, id) => {
        const list = (get().bookmarks[serverId] || []).filter((b) => b.id !== id)
        set((s) => ({ bookmarks: { ...s.bookmarks, [serverId]: list } }))
      },
      rename: (serverId, id, name) => {
        const list = renameBookmark(get().bookmarks[serverId] || [], id, name)
        set((s) => ({ bookmarks: { ...s.bookmarks, [serverId]: list } }))
      },
      move: (serverId, id, dir) => {
        const list = moveBookmark(get().bookmarks[serverId] || [], id, dir)
        set((s) => ({ bookmarks: { ...s.bookmarks, [serverId]: list } }))
      },
      jump: (serverId, id) => (get().bookmarks[serverId] || []).find((b) => b.id === id)
    }),
    { name: 'shelflux:bookmarks' }
  )
)

export interface PortForwardRule {
  id: string
  serverId: string
  name: string
  kind: 'local' | 'remote' | 'dynamic'
  bindAddr: string
  bindPort: number
  destHost: string
  destPort: number
  /** Start automatically when Shelflux launches */
  autoStart?: boolean
}

export interface TunnelRuntimeState {
  state: 'stopped' | 'starting' | 'running' | 'reconnecting' | 'error'
  active: boolean
  connections: number
  totalConnections?: number
  bytesIn?: number
  bytesOut?: number
  startedAt?: number
  attempts?: number
  error?: string
  remoteBoundPort?: number
  /** 'global' = panel rule; 'session' = bound to a server connection */
  owner?: 'global' | 'session'
  serverId?: string
}

interface ForwardState {
  rules: PortForwardRule[]
  runtimes: Record<string, TunnelRuntimeState>
  addRule: (rule: PortForwardRule) => void
  updateRule: (rule: PortForwardRule) => void
  removeRule: (id: string) => void
  setRuntime: (id: string, rt: TunnelRuntimeState) => void
  /** Apply a main-process status event (carries owner/server info too). */
  applyStatus: (rt: ForwardRuntime) => void
  setRules: (rules: PortForwardRule[]) => void
}

export const useForwardStore = create<ForwardState>()(
  persist(
    (set) => ({
      rules: [],
      runtimes: {},
      addRule: (rule) => set((s) => ({ rules: [...s.rules, rule] })),
      updateRule: (rule) =>
        set((s) => ({ rules: s.rules.map((r) => (r.id === rule.id ? rule : r)) })),
      removeRule: (id) =>
        set((s) => {
          const runtimes = { ...s.runtimes }
          delete runtimes[id]
          return { rules: s.rules.filter((r) => r.id !== id), runtimes }
        }),
      setRuntime: (id, rt) => set((s) => ({ runtimes: { ...s.runtimes, [id]: rt } })),
      applyStatus: (rt) =>
        set((s) => ({
          runtimes: {
            ...s.runtimes,
            [rt.id]: {
              state: rt.state ?? (rt.active ? 'running' : 'error'),
              active: !!rt.active,
              connections: rt.connections || 0,
              totalConnections: rt.totalConnections,
              bytesIn: rt.bytesIn,
              bytesOut: rt.bytesOut,
              startedAt: rt.startedAt,
              attempts: rt.attempts,
              error: rt.error,
              remoteBoundPort: rt.remoteBoundPort,
              owner: rt.owner ?? 'global',
              serverId: rt.serverId
            }
          }
        })),
      setRules: (rules) => set({ rules })
    }),
    {
      name: 'shelflux:port-forwards',
      partialize: (s) => ({ rules: s.rules })
    }
  )
)

export interface AppState {
  serverPickerOpen: boolean
  serverFormOpen: boolean
  editingServer: Server | null
  presetGroupId: string | null
  settingsOpen: boolean
  forwardOpen: boolean
  /** ⌘K 快捷命令面板（design-v1.1-ui §2.1） */
  quickCommandsOpen: boolean
  /** 打开设置时直达的 tab（快捷命令面板「管理…」用） */
  settingsInitialTab: string | null
  focusedPanelId: string | null
  setServerPickerOpen: (v: boolean) => void
  openServerForm: (server?: Server | null, groupId?: string | null) => void
  closeServerForm: () => void
  setSettingsOpen: (v: boolean, initialTab?: string | null) => void
  setForwardOpen: (v: boolean) => void
  setQuickCommandsOpen: (v: boolean) => void
  setFocusedPanel: (id: string | null) => void
}

export const useAppStore = create<AppState>()((set) => ({
  serverPickerOpen: false,
  serverFormOpen: false,
  editingServer: null,
  presetGroupId: null,
  settingsOpen: false,
  forwardOpen: false,
  quickCommandsOpen: false,
  settingsInitialTab: null,
  focusedPanelId: null,
  setServerPickerOpen: (v) => set({ serverPickerOpen: v }),
  openServerForm: (server = null, groupId = null) =>
    set({ serverFormOpen: true, editingServer: server, presetGroupId: groupId }),
  closeServerForm: () => set({ serverFormOpen: false, editingServer: null, presetGroupId: null }),
  setSettingsOpen: (v, initialTab = null) => set({ settingsOpen: v, settingsInitialTab: v ? initialTab : null }),
  setForwardOpen: (v) => set({ forwardOpen: v }),
  setQuickCommandsOpen: (v) => set({ quickCommandsOpen: v }),
  setFocusedPanel: (id) => set({ focusedPanelId: id })
}))
