import { create } from 'zustand'
import type { PaneLeaf, PaneNode, Server, Tab, TabKind } from '@/types'
import { serverDisplayTitle } from './server-store'
import { api } from '@/lib/ipc'
import { applyPin, moveTab } from '@/lib/tab-order'
import { makeLeaf, nextLeafId, patchLeaf, removeLeaf, setRatio, splitLeaf } from '@/lib/pane-tree'

/** Session-bound SSH tunnels follow shell/SFTP tabs (Xshell-style). */
function isSessionTab(kind: TabKind): boolean {
  return kind === 'ssh' || kind === 'sftp'
}

/** 终端类页签（可分屏）：本地终端与 SSH shell */
export function isTerminalKind(kind: TabKind): boolean {
  return kind === 'ssh' || kind === 'local'
}

/** 新建终端页签时同时生成单叶子 pane 树 */
function newPaneLeaf(): PaneLeaf {
  return makeLeaf(crypto.randomUUID())
}

interface TabState {
  tabs: Tab[]
  activeId: string | null
  /** Focus existing same server+kind unless forceNew */
  openTab: (server: Server, kind: TabKind, opts?: { forceNew?: boolean }) => string
  setActive: (id: string) => void
  closeTab: (id: string) => void
  closeActive: () => void
  nextTab: () => void
  prevTab: () => void
  setSessionId: (tabId: string, sessionId: string) => void
  findByKey: (serverId: string, kind: TabKind) => Tab | undefined
  /** Rename via customTitle; empty string restores the auto title */
  renameTab: (id: string, title: string) => void
  setPinned: (id: string, pinned: boolean) => void
  /** color = token key (accent/mint/amber/coral/violet/cyan); undefined clears */
  setTabColor: (id: string, color?: string) => void
  reorderTab: (id: string, toIndex: number) => void
  /** Close all except `id` (pinned tabs are protected) */
  closeOthers: (id: string) => void
  /** Close tabs right of `id` (pinned tabs are protected) */
  closeToRight: (id: string) => void
  /**
   * 每会话外观覆盖（批次 2）：传 undefined 表示不改动该项；
   * 传 '' 表示清除覆盖、回落全局设置。
   */
  setTabAppearance: (
    id: string,
    patch: { cursorStyle?: 'block' | 'underline' | 'bar' | ''; colorScheme?: string }
  ) => void
  /** 分屏（批次 5）：在 paneId 处按方向分割，返回新 pane id；页签不存在返回 null */
  splitPane: (tabId: string, paneId: string, direction: 'vertical' | 'horizontal') => string | null
  /** 关闭 pane；最后一个 pane 返回 last=true，由调用方走关闭页签 */
  closePane: (tabId: string, paneId: string) => { last: boolean; focus: string | null }
  /** 拖拽分割线后更新比例 */
  setPaneRatio: (tabId: string, splitId: string, ratio: number) => void
  focusPane: (tabId: string, paneId: string) => void
  /** ⌘[ / ⌘] 循环切换聚焦 pane */
  cyclePaneFocus: (tabId: string, delta: number) => void
  /** 每 pane 外观覆盖（批次 5）：null 清除该项回落上层，undefined 不改动 */
  setPaneAppearance: (
    tabId: string,
    paneId: string,
    patch: { cursorStyle?: 'block' | 'underline' | 'bar' | null; colorScheme?: string | null }
  ) => void
  /** 旧页签/异常态兜底：补建 pane 根节点 */
  ensurePanes: (tabId: string, root: PaneNode) => void
}

function uniqueTitle(tabs: Tab[], server: Server, kind: TabKind): string {
  const base = serverDisplayTitle(server)
  const same = tabs.filter((t) => t.server.id === server.id && t.kind === kind)
  if (!same.length) return base
  // second+ instance: append #n
  return `${base} #${same.length + 1}`
}

export const useTabStore = create<TabState>()((set, get) => ({
  tabs: [],
  activeId: null,
  findByKey: (serverId, kind) => get().tabs.find((t) => t.server.id === serverId && t.kind === kind),
  openTab: (server, kind, opts) => {
    if (!opts?.forceNew) {
      const existing = get().findByKey(server.id, kind)
      if (existing) {
        set({ activeId: existing.id })
        return existing.id
      }
    }
    const pane = newPaneLeaf()
    const tab: Tab = {
      id: crypto.randomUUID(),
      kind,
      title: uniqueTitle(get().tabs, server, kind),
      server,
      ...(isTerminalKind(kind) ? { panes: pane, focusedPaneId: pane.id } : {})
    }
    set((s) => ({ tabs: [...s.tabs, tab], activeId: tab.id }))
    // 每个 session 页签都计数；与 closeTab 严格成对，避免引用计数泄漏。
    if (isSessionTab(kind)) {
      void api.tunnelSessionOpened(server).catch(() => {})
    }
    return tab.id
  },
  setActive: (id) => set({ activeId: id }),
  closeTab: (id) =>
    set((s) => {
      const idx = s.tabs.findIndex((t) => t.id === id)
      if (idx < 0) return s
      const closing = s.tabs[idx]
      const tabs = s.tabs.filter((t) => t.id !== id)
      let activeId = s.activeId
      if (s.activeId === id) {
        activeId = tabs.length ? tabs[Math.min(idx, tabs.length - 1)].id : null
      }
      // 每关闭一个 session 页签就减一；主进程在计数归零时停止隧道。
      if (isSessionTab(closing.kind)) {
        void api.tunnelSessionClosed(closing.server.id).catch(() => {})
      }
      return { tabs, activeId }
    }),
  closeActive: () => {
    const { activeId, closeTab } = get()
    if (activeId) closeTab(activeId)
  },
  nextTab: () => {
    const { tabs, activeId } = get()
    if (!tabs.length) return
    const i = tabs.findIndex((t) => t.id === activeId)
    const n = tabs[(i + 1) % tabs.length]
    set({ activeId: n.id })
  },
  prevTab: () => {
    const { tabs, activeId } = get()
    if (!tabs.length) return
    const i = tabs.findIndex((t) => t.id === activeId)
    const n = tabs[(i - 1 + tabs.length) % tabs.length]
    set({ activeId: n.id })
  },
  setSessionId: (tabId, sessionId) =>
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, sessionId } : t))
    })),
  renameTab: (id, title) =>
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === id ? { ...t, customTitle: title.trim() || undefined } : t
      )
    })),
  setPinned: (id, pinned) => set((s) => ({ tabs: applyPin(s.tabs, id, pinned) })),
  setTabColor: (id, color) =>
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === id ? { ...t, color: color || undefined } : t))
    })),
  reorderTab: (id, toIndex) => set((s) => ({ tabs: moveTab(s.tabs, id, toIndex) })),
  setTabAppearance: (id, patch) =>
    set((s) => ({
      tabs: s.tabs.map((t) => {
        if (t.id !== id) return t
        // undefined = 不变；'' = 清除该项回落全局设置
        const cursorStyle =
          patch.cursorStyle === undefined ? t.cursorStyle : patch.cursorStyle || undefined
        const colorScheme =
          patch.colorScheme === undefined ? t.colorScheme : patch.colorScheme || undefined
        return { ...t, cursorStyle, colorScheme }
      })
    })),
  splitPane: (tabId, paneId, direction) => {
    const newPaneId = crypto.randomUUID()
    const splitId = crypto.randomUUID()
    const tab = get().tabs.find((t) => t.id === tabId)
    if (!tab) return null
    // 兜底：老页签尚无 pane 树时，以当前 pane 为唯一叶子建根
    const root: PaneNode = tab.panes ?? makeLeaf(paneId)
    const next = splitLeaf(root, paneId, direction, newPaneId, splitId)
    if (next === root) return null
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, panes: next, focusedPaneId: newPaneId } : t))
    }))
    return newPaneId
  },
  closePane: (tabId, paneId) => {
    const tab = get().tabs.find((t) => t.id === tabId)
    if (!tab?.panes) return { last: true, focus: null }
    const { root, nextFocus } = removeLeaf(tab.panes, paneId)
    if (!root) return { last: true, focus: null }
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId ? { ...t, panes: root, focusedPaneId: nextFocus ?? paneId } : t
      )
    }))
    return { last: false, focus: nextFocus }
  },
  setPaneRatio: (tabId, splitId, ratio) =>
    set((s) => ({
      tabs: s.tabs.map((t) => {
        if (t.id !== tabId || !t.panes) return t
        const root = setRatio(t.panes, splitId, ratio)
        return root === t.panes ? t : { ...t, panes: root }
      })
    })),
  focusPane: (tabId, paneId) =>
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId && t.focusedPaneId !== paneId ? { ...t, focusedPaneId: paneId } : t
      )
    })),
  cyclePaneFocus: (tabId, delta) => {
    const tab = get().tabs.find((t) => t.id === tabId)
    if (!tab?.panes) return
    const cur = tab.focusedPaneId ?? ''
    const next = nextLeafId(tab.panes, cur, delta)
    if (next !== cur) get().focusPane(tabId, next)
  },
  setPaneAppearance: (tabId, paneId, patch) =>
    set((s) => ({
      tabs: s.tabs.map((t) => {
        if (t.id !== tabId || !t.panes) return t
        const p: Partial<Omit<PaneLeaf, 'kind' | 'id'>> = {}
        // null = 清除该项回落上层；undefined = 不改动
        if (patch.cursorStyle !== undefined) p.cursorStyle = patch.cursorStyle ?? undefined
        if (patch.colorScheme !== undefined) p.colorScheme = patch.colorScheme ?? undefined
        if (!Object.keys(p).length) return t
        const root = patchLeaf(t.panes, paneId, p)
        return root === t.panes ? t : { ...t, panes: root }
      })
    })),
  ensurePanes: (tabId, root) =>
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId && !t.panes ? { ...t, panes: root, focusedPaneId: t.focusedPaneId ?? root.id } : t
      )
    })),
  closeOthers: (id) => {
    const { tabs, closeTab } = get()
    for (const t of tabs) {
      if (t.id !== id && !t.pinned) closeTab(t.id)
    }
  },
  closeToRight: (id) => {
    const { tabs, closeTab } = get()
    const idx = tabs.findIndex((t) => t.id === id)
    if (idx < 0) return
    for (const t of tabs.slice(idx + 1)) {
      if (!t.pinned) closeTab(t.id)
    }
  }
}))

export function defaultKindForProtocol(protocol: Server['protocol']): TabKind {
  return protocol === 'sftp' ? 'sftp' : protocol
}

export function openLocalTerminal(): string {
  const pane = newPaneLeaf()
  const tab: Tab = {
    id: crypto.randomUUID(),
    kind: 'local',
    title: '本地终端',
    panes: pane,
    focusedPaneId: pane.id,
    server: {
      id: `local-${crypto.randomUUID()}`,
      protocol: 'ssh',
      host: 'localhost',
      port: 22,
      username: 'local'
    }
  }
  useTabStore.setState((s) => ({ tabs: [...s.tabs, tab], activeId: tab.id }))
  return tab.id
}
