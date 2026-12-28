import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, on } from '@/lib/ipc'
import { friendlyNetError } from '@/lib/errors'
import { toast, truncate } from '@/stores/toast-store'
import { askConfirm, askPrompt, askOverwrite, hasOpenDialog } from '@/stores/dialog-store'
import { showContextMenu, useContextMenuStore, type ContextMenuItem } from '@/stores/context-menu-store'
import { useSettingsStore } from '@/stores/settings-store'
import { useTransferStore } from '@/stores/transfer-store'
import { useBookmarkStore } from '@/stores/ui-store'
import { useAppStore } from '@/stores/ui-store'
import { useTabStore } from '@/stores/tab-store'
import { useClipStore, getClip } from '@/stores/clip-store'
import { DND_MAX_FILES, dndLocalPath, isOutsideWindow, splitByAutoLimit } from '@/lib/drag-out'
import { FileIcon, prewarmFileIcons } from '@/components/FileIcon'
import { BatchRenameModal, type BatchRenameTarget } from '@/components/BatchRenameModal'
import { ChecksumDialog, type ChecksumTarget } from '@/components/ChecksumDialog'
import { RemoteSearchBar, RemoteSearchResults, RemoteSearchToolbarButton } from '@/components/RemoteSearch'
import { SyncWizard } from '@/components/SyncWizard'
import { ViewModeSeg } from '@/components/ViewModeSeg'
import { QuickLookModal } from '@/components/QuickLookModal'
import { FileInfoDialog } from '@/components/FileInfoDialog'
import { Thumb } from '@/components/Thumb'
import { GRID_ROW_H, chunkRows, gridCols } from '@/lib/grid-view'
import { visibleEntries } from '@/lib/entry-list'
import { isArchiveName } from '@/lib/archive-name'
import { planMove, moveSkipMessage } from '@/lib/move-plan'
import { runTransferQueue } from '@/lib/queue-runner'
import {
  extKeyOf,
  getCachedOpenWithApps,
  hasCachedOpenWithApps,
  loadOpenWithApps,
  subscribeOpenWithApps,
  primeOpenWithApps
} from '@/lib/open-with-cache'
import { FavoritesBar } from '@/components/FavoritesBar'
import { VirtualList } from '@/components/VirtualList'
import {
  basename,
  formatBytes,
  formatDateTime,
  formatDateCompact,
  formatMode,
  joinPath,
  normalizePath,
  parentPath,
  pathSegments,
  typeLabel,
  uniqueCopyName
} from '@/lib/path'
import type { FileEntry, Server, Tab, ViewMode } from '@/types'

type Side = 'local' | 'remote'
type SortKey = 'name' | 'size' | 'modified' | 'type'

/** 启动后预热最常见的几类文件，右键「打开方式」首次展开也能立刻显示应用 */
const COMMON_OPEN_EXTS = ['.md', '.txt', '.json', '.js', '.ts', '.py', '.png', '.pdf']

interface FolderTab {
  id: string
  path: string
}

interface PanelState {
  tabs: FolderTab[]
  activeTabId: string
  entries: FileEntry[]
  loading: boolean
  search: string
  sortKey: SortKey
  sortAsc: boolean
  selection: Set<string>
  lastAnchor: string | null
  renaming: string | null
  editingPath: boolean
  error: string | null
  dragCols: { size: number; modified: number; type: number }
}

const MIN_NAME_W = 100
const COL = { size: 90, modified: 150, type: 80 }

const FolderPlusSvg = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M1.8 12.5V4.2a.8.8 0 0 1 .8-.8h3.1l1.3 1.7h5.4a.8.8 0 0 1 .8.8v6.6a.8.8 0 0 1-.8.8H2.6a.8.8 0 0 1-.8-.8Z" />
    <path d="M8 8v3.4M6.3 9.7h3.4" />
  </svg>
)

function createPanel(path: string): PanelState {
  const id = crypto.randomUUID()
  return {
    tabs: [{ id, path }],
    activeTabId: id,
    entries: [],
    loading: false,
    search: '',
    sortKey: 'name',
    sortAsc: true,
    selection: new Set(),
    lastAnchor: null,
    renaming: null,
    error: null,
    editingPath: false,
    dragCols: { ...COL }
  }
}

export function SftpView({ tab, hidden }: { tab: Tab; hidden: boolean }) {
  const server = tab.server
  const [local, setLocal] = useState<PanelState | null>(null)
  const [remote, setRemote] = useState<PanelState | null>(null)
  // 镜像最新面板状态：右键菜单 action 是延迟执行的闭包，必须读最新 selection，
  // 否则"选中 A → 右键 B"会对旧选择 A 操作（误删/误传）
  const localRef = useRef<PanelState | null>(null)
  const remoteRef = useRef<PanelState | null>(null)
  localRef.current = local
  remoteRef.current = remote
  const [ready, setReady] = useState(false)
  const [localBuiltins, setLocalBuiltins] = useState<string[]>([])
  /** 同侧拖拽时指针下的合法目标文件夹（用于行高亮与 ghost 提示） */
  const [dropTarget, setDropTarget] = useState<{ side: Side; path: string } | null>(null)
  const dropTargetRef = useRef<{ side: Side; path: string } | null>(null)
  const [batchRename, setBatchRename] = useState<{ side: Side; targets: BatchRenameTarget[]; allNames: string[] } | null>(null)
  const [checksum, setChecksum] = useState<{ target: ChecksumTarget; counterpart: ChecksumTarget | null } | null>(null)
  const [quickLook, setQuickLook] = useState<{ side: Side; path: string } | null>(null)
  const [rsOpen, setRsOpen] = useState(false)
  const [syncOpen, setSyncOpen] = useState(false)
  const [rsPattern, setRsPattern] = useState('')
  const [rsDepth, setRsDepth] = useState(3)
  const [rsRunning, setRsRunning] = useState(false)
  const [rsHits, setRsHits] = useState<FileEntry[]>([])
  const [rsScanned, setRsScanned] = useState(0)
  const [rsError, setRsError] = useState<string | null>(null)
  const [rsShowing, setRsShowing] = useState(false)
  const rsRef = useRef<{ taskId: string; off: (() => void) | null }>({ taskId: '', off: null })
  const clickRef = useRef<{ path: string; time: number } | null>(null)
  const mDownRef = useRef<{ x: number; y: number; side: Side; path: string; onRow: boolean } | null>(null)
  const ghostRef = useRef<HTMLDivElement | null>(null)
  const dragModeRef = useRef<'none' | 'band' | 'transfer'>('none')
  const dragOutRef = useRef(false)
  const dragItemsRef = useRef<FileEntry[]>([])
  const pendingRenameRef = useRef<string | null>(null)
  const pendingSelectRef = useRef<{ side: Side; path: string } | null>(null)
  /** 最近一次打开的右键菜单：应用列表异步到达时就地刷新，避免用户重开菜单 */
  const lastMenuRef = useRef<{
    x: number
    y: number
    items: ContextMenuItem[]
    rebuild: () => ContextMenuItem[]
  } | null>(null)
  const [rubber, setRubber] = useState<{
    side: Side
    x1: number
    y1: number
    x2: number
    y2: number
  } | null>(null)
  const settings = useSettingsStore()
  const transfers = useTransferStore()
  const bookmarks = useBookmarkStore()
  const setFocusedPanel = useAppStore((s) => s.setFocusedPanel)
  const focusedPanelId = useAppStore((s) => s.focusedPanelId)
  const openTabStore = useTabStore()

  // init
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      let localPath = server.defaultLocalPath || ''
      if (!localPath) {
        try {
          localPath = await api.localHome()
        } catch {
          localPath = '/'
        }
      }
      const remotePath = server.defaultRemotePath || '/'
      if (cancelled) return
      // Resolve common local folders for the favorites bar
      try {
        const home = await api.localHome()
        const candidates = [home, `${home}/Desktop`, `${home}/Documents`, `${home}/Downloads`]
        const existing: string[] = []
        for (const p of candidates) {
          if (await api.localExists(p)) existing.push(p)
        }
        if (!cancelled) setLocalBuiltins(existing)
      } catch {
        /* ignore */
      }
      setLocal(createPanel(localPath))
      setRemote(createPanel(remotePath))
      setReady(true)
    })()
    return () => {
      cancelled = true
    }
  }, [server.id])

  // Load directory by explicit path — avoids stale closures that revert navigation
  const loadDirInflight = useRef<Set<string>>(new Set())
  /** Suppress dir-changed auto-refresh while transfers/rename are in flight */
  const suppressRefreshRef = useRef(0)

  const bumpSuppress = (ms = 1200) => {
    suppressRefreshRef.current = Date.now() + ms
  }

  const isRefreshSuppressed = () => Date.now() < suppressRefreshRef.current

  const entriesSignature = (list: FileEntry[]) =>
    list.map((e) => `${e.path}|${e.kind}|${e.size}|${e.modified ?? ''}`).join('\n')

  const loadDir = useCallback(
    async (side: Side, path: string, opts?: { silent?: boolean }) => {
      if (!path) return
      const key = `${side}:${normalizePath(path)}`
      if (loadDirInflight.current.has(key)) return
      loadDirInflight.current.add(key)

      const setPanel = side === 'local' ? setLocal : setRemote
      // Only show loading chrome when list is empty (first paint) — avoid flicker on refresh
      if (!opts?.silent) {
        setPanel((p) => (p && p.entries.length === 0 ? { ...p, loading: true } : p))
      }
      try {
        const entries =
          side === 'local'
            ? ((await api.localList(path)) as FileEntry[])
            : ((await api.sftpList(server, path) as FileEntry[]))
        setPanel((p) => {
          if (!p) return p
          const active = p.tabs.find((t) => t.id === p.activeTabId)
          if (!active || normalizePath(active.path) !== normalizePath(path)) {
            return { ...p, loading: false, error: null }
          }
          // Skip setState when listing is identical — prevents list jitter during transfers
          if (!p.renaming && entriesSignature(p.entries) === entriesSignature(entries)) {
            return { ...p, loading: false, error: null }
          }
          const pending = pendingRenameRef.current
          if (pending) {
            pendingRenameRef.current = null
            const found = entries.find((e) => e.path === pending)
            if (found) {
              return {
                ...p,
                entries,
                loading: false,
                renaming: pending,
                selection: new Set([pending]),
                lastAnchor: pending,
                error: null
              }
            }
          }
          const want = pendingSelectRef.current
          if (want && want.side === side) {
            pendingSelectRef.current = null
            if (entries.some((e) => e.path === want.path)) {
              return {
                ...p,
                entries,
                loading: false,
                selection: new Set([want.path]),
                lastAnchor: want.path,
                error: null
              }
            }
          }
          return { ...p, entries, loading: false, error: null }
        })
        // Warm OS icons so the list doesn't flash SVG fallbacks
        prewarmFileIcons(entries)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setPanel((p) => (p ? { ...p, loading: false, error: msg } : p))
      } finally {
        loadDirInflight.current.delete(key)
      }
    },
    [server]
  )

  const refreshSide = useCallback(
    async (side: Side) => {
      const panel = side === 'local' ? local : remote
      if (!panel) return
      const active = panel.tabs.find((t) => t.id === panel.activeTabId)
      if (!active) return
      await loadDir(side, active.path)
    },
    [local, remote, loadDir]
  )

  useEffect(() => {
    if (ready) {
      refreshSide('local')
      refreshSide('remote')
    }
  }, [ready]) // eslint-disable-line react-hooks/exhaustive-deps

  // dir changed auto refresh — skip while renaming/transferring to avoid flicker
  useEffect(() => {
    if (!ready) return
    const timers: Record<string, number> = {}
    const off = on('sftp-dir-changed', (...args: unknown[]) => {
      const e = args[0] as { side: Side; dir: string }
      const key = `${e.side}:${normalizePath(e.dir)}`
      window.clearTimeout(timers[key])
      // Longer debounce while transfers are running
      const delay = isRefreshSuppressed() ? 1500 : 500
      timers[key] = window.setTimeout(() => {
        if (isRefreshSuppressed()) {
          // Re-arm once more after busy window
          window.clearTimeout(timers[key])
          timers[key] = window.setTimeout(() => {
            const panel = e.side === 'local' ? local : remote
            if (!panel || panel.renaming || isRefreshSuppressed()) return
            const active = panel.tabs.find((t) => t.id === panel.activeTabId)
            if (active && normalizePath(active.path) === normalizePath(e.dir)) {
              void loadDir(e.side, active.path, { silent: true })
            }
          }, 800)
          return
        }
        const panel = e.side === 'local' ? local : remote
        if (!panel) return
        if (panel.renaming) return
        const active = panel.tabs.find((t) => t.id === panel.activeTabId)
        if (active && normalizePath(active.path) === normalizePath(e.dir)) {
          void loadDir(e.side, active.path, { silent: true })
        }
      }, delay)
    })
    return () => off()
  }, [ready, local, remote, loadDir])

  const getPath = (side: Side) => {
    const panel = side === 'local' ? localRef.current : remoteRef.current
    if (!panel) return ''
    return panel.tabs.find((t) => t.id === panel.activeTabId)?.path || ''
  }

  // 远端文件外部编辑回传：单一全局订阅，避免每次打开文件都累积监听器
  useEffect(() => {
    if (!ready) return
    const off = on('remote-file-synced', (...args: unknown[]) => {
      const e = args[0] as { status: string; message: string; name: string }
      if (e.status === 'synced') {
        toast.success('已同步到服务器', e.message || e.name)
        void loadDir('remote', getPath('remote'), { silent: true })
      } else if (e.status === 'error') {
        toast.error('同步失败', e.message)
      } else if (e.status === 'stopped') {
        toast.warn('已停止监控', e.message)
      }
    })
    return () => off()
  }, [ready, loadDir]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Switch folder tab and load that tab's directory (entries were shared before) */
  const switchFolderTab = (side: Side, tabId: string, tabPath: string) => {
    const setPanel = side === 'local' ? setLocal : setRemote
    const panel = side === 'local' ? local : remote
    if (!panel) return
    const prev = panel.tabs.find((t) => t.id === panel.activeTabId)
    setPanel((p) =>
      p ? { ...p, activeTabId: tabId, selection: new Set(), renaming: null, search: '' } : p
    )
    // Always load target tab path (even if same path — keeps list in sync)
    void loadDir(side, tabPath, { silent: true })
  }

  const closeFolderTab = (side: Side, tabId: string) => {
    const setPanel = side === 'local' ? setLocal : setRemote
    const panel = side === 'local' ? local : remote
    if (!panel || panel.tabs.length <= 1) return
    const tabs = panel.tabs.filter((t) => t.id !== tabId)
    const wasActive = panel.activeTabId === tabId
    const nextActive = wasActive ? tabs[Math.max(0, panel.tabs.findIndex((t) => t.id === tabId) - 1)] || tabs[0] : null
    const nextId = wasActive ? (nextActive || tabs[0]).id : panel.activeTabId
    const nextPath = wasActive ? (nextActive || tabs[0]).path : null
    setPanel((p) =>
      p
        ? {
            ...p,
            tabs,
            activeTabId: nextId,
            selection: new Set(),
            renaming: null
          }
        : p
    )
    if (wasActive && nextPath) void loadDir(side, nextPath, { silent: true })
  }

  const addFolderTab = (side: Side) => {
    const setPanel = side === 'local' ? setLocal : setRemote
    const panel = side === 'local' ? local : remote
    if (!panel) return
    const cur = panel.tabs.find((t) => t.id === panel.activeTabId)
    const path = cur?.path || '/'
    const id = crypto.randomUUID()
    setPanel((p) =>
      p ? { ...p, tabs: [...p.tabs, { id, path }], activeTabId: id, selection: new Set() } : p
    )
    void loadDir(side, path, { silent: true })
  }

  const navigate = (side: Side, path: string) => {
    if (side === 'remote') setRsShowing(false)
    const setPanel = side === 'local' ? setLocal : setRemote
    setPanel((p) => {
      if (!p) return p
      return {
        ...p,
        tabs: p.tabs.map((t) => (t.id === p.activeTabId ? { ...t, path } : t)),
        selection: new Set(),
        search: '',
        renaming: null,
        loading: true,
        entries: []
      }
    })
    void loadDir(side, path)
  }

  const visibleList = (panel: PanelState) =>
    visibleEntries(
      panel.entries,
      panel.search,
      useSettingsStore.getState().hideDotFiles,
      panel.sortKey,
      panel.sortAsc
    )

  const setSelection = (side: Side, sel: Set<string>, anchor?: string | null) => {
    const setPanel = side === 'local' ? setLocal : setRemote
    setPanel((p) => (p ? { ...p, selection: sel, lastAnchor: anchor !== undefined ? anchor : p.lastAnchor } : p))
  }

  /** 键盘移动选择后把目标行滚入可视区（详情 28px / 网格 GRID_ROW_H） */
  const scrollEntryIntoView = (side: Side, path: string) => {
    const el = document.querySelector(
      `.sftp-panel-col[data-side="${side}"] .sftp-files-list`
    ) as HTMLElement | null
    const panel = side === 'local' ? local : remote
    if (!el || !panel) return
    const list = visibleList(panel)
    const idx = list.findIndex((x) => x.path === path)
    if (idx < 0) return
    const HEADER_H = 28
    const bodyH = Math.max(0, el.clientHeight - HEADER_H)
    const grid = useSettingsStore.getState().viewMode === 'grid'
    const rowH = grid ? GRID_ROW_H : 28
    const rowTop = grid ? Math.floor(idx / gridCols(el.clientWidth || 480)) * rowH : idx * rowH
    if (rowTop < el.scrollTop) el.scrollTop = rowTop
    else if (rowTop + rowH > el.scrollTop + bodyH) el.scrollTop = rowTop + rowH - bodyH
  }

  const selectClick = (side: Side, item: FileEntry, e: React.MouseEvent) => {
    const panel = side === 'local' ? local : remote
    if (!panel) return
    if (e.shiftKey && panel.lastAnchor) {
      const list = visibleList(panel)
      const a = list.findIndex((x) => x.path === panel.lastAnchor)
      const b = list.findIndex((x) => x.path === item.path)
      if (a >= 0 && b >= 0) {
        const [s, en] = a < b ? [a, b] : [b, a]
        const sel = new Set<string>()
        for (let i = s; i <= en; i++) sel.add(list[i].path)
        setSelection(side, sel, panel.lastAnchor)
        return
      }
    }
    if (e.ctrlKey || e.metaKey) {
      const sel = new Set(panel.selection)
      if (sel.has(item.path)) sel.delete(item.path)
      else sel.add(item.path)
      setSelection(side, sel, item.path)
      return
    }
    setSelection(side, new Set([item.path]), item.path)
  }

  const handleItemClick = (side: Side, item: FileEntry, e: React.MouseEvent) => {
    const panel = side === 'local' ? local : remote
    if (!panel) return
    if (panel.renaming) return
    selectClick(side, item, e)

    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      clickRef.current = null
      return
    }

    const now = Date.now()
    const last = clickRef.current
    clickRef.current = { path: item.path, time: now }

    if (last && last.path === item.path) {
      const gap = now - last.time
      // Fast double-click: open dir / transfer file
      // Slightly more generous window for Electron/WebView click timing
      if (gap <= 700) {
        clickRef.current = null
        if (item.kind === 'dir') {
          navigate(side, item.path)
        } else {
          // 双击打开（远端：下载进度进入队列并自动同步保存）；传输请用拖拽/工具栏/右键
          void openItem(side, item)
        }
        return
      }
      if (gap <= 3000) {
        clickRef.current = null
        const setPanel = side === 'local' ? setLocal : setRemote
        setPanel((p) => (p ? { ...p, renaming: item.path } : p))
        return
      }
    }
  }

  const commitRename = async (side: Side, item: FileEntry, newName: string) => {
    const setPanel = side === 'local' ? setLocal : setRemote
    const name = newName.trim()
    setPanel((p) => (p ? { ...p, renaming: null } : p))
    if (!name || name === item.name) return
    const dir = parentPath(item.path)
    const to = joinPath(dir, name)
    // Optimistic rename in place — no full list flash
    setPanel((p) => {
      if (!p) return p
      return {
        ...p,
        entries: p.entries.map((e) =>
          e.path === item.path ? { ...e, name, path: to } : e
        ),
        selection: new Set([to]),
        lastAnchor: to
      }
    })
    try {
      if (side === 'local') await api.localRename(item.path, to)
      else await api.sftpRename(server, item.path, to)
      void loadDir(side, dir, { silent: true })
    } catch (err) {
      toast.error('重命名失败', err instanceof Error ? err.message : String(err))
      void loadDir(side, dir, { silent: true })
    }
  }

  /** 批量重命名：≥2 个选中文件时可用 */
  const openBatchRename = (side: Side) => {
    const sel = getSelectedItems(side).filter((e) => e.kind !== 'dir')
    if (sel.length < 2) return
    const panel = side === 'local' ? localRef.current : remoteRef.current
    setBatchRename({
      side,
      targets: sel.map((e) => ({ name: e.name, path: e.path })),
      allNames: (panel?.entries || []).map((e) => e.name)
    })
  }

  const batchRenameApply = async (side: Side, fromPath: string, toName: string) => {
    const dir = parentPath(fromPath)
    const to = joinPath(dir, toName)
    if (side === 'local') await api.localRename(fromPath, to)
    else await api.sftpRename(server, fromPath, to)
  }

  /** 校验和：对面面板同名文件作为对照（存在时） */
  const openChecksum = async (side: Side, items: FileEntry[]) => {
    const item = items.find((e) => e.kind !== 'dir') ?? items[0]
    if (!item) return
    const target: ChecksumTarget = { side, name: item.name, path: item.path }
    let counterpart: ChecksumTarget | null = null
    if (side === 'remote') {
      const lp = localRef.current
      const ldir = getPath('local')
      const hit = lp?.entries.find((e) => e.name === item.name && e.kind !== 'dir')
      if (hit) counterpart = { side: 'local', name: hit.name, path: hit.path }
      else if (ldir) {
        const guess = joinPath(ldir, item.name)
        if (await api.localExists(guess).catch(() => false)) {
          counterpart = { side: 'local', name: item.name, path: guess }
        }
      }
    } else {
      const rp = remoteRef.current
      const hit = rp?.entries.find((e) => e.name === item.name && e.kind !== 'dir')
      if (hit) counterpart = { side: 'remote', name: hit.name, path: hit.path }
    }
    setChecksum({ target, counterpart })
  }

  /* ---------- 远端递归搜索（§2.8） ---------- */

  const rsCleanup = useCallback(() => {
    rsRef.current.off?.()
    rsRef.current = { taskId: '', off: null }
  }, [])

  // 卸载：先取消在跑的远端 BFS（否则 depth=不限 搜索在主进程继续跑，审查 #58），再清订阅
  useEffect(() => {
    return () => {
      if (rsRef.current.taskId) void api.remoteSearchCancel(rsRef.current.taskId).catch(() => {})
      rsCleanup()
    }
  }, [rsCleanup])

  const rsStart = () => {
    const pattern = rsPattern.trim()
    if (!pattern || rsRunning) return
    const root = getPath('remote') || '/'
    const taskId = crypto.randomUUID()
    rsCleanup()
    rsRef.current.taskId = taskId
    setRsShowing(true)
    setRsRunning(true)
    setRsHits([])
    setRsScanned(0)
    setRsError(null)
    const off = on(`remote-search-${taskId}`, (...args: unknown[]) => {
      const p = args[0] as {
        items?: { name: string; path: string; kind: 'file' | 'dir'; size: number; modified?: number }[]
        done?: boolean
        scanned?: number
        error?: string
      }
      if (p.items?.length) {
        setRsHits((prev) => [
          ...prev,
          ...p.items!.map((h) => ({
            name: h.name,
            path: h.path,
            kind: h.kind,
            size: h.size || 0,
            modified: h.modified,
            isSymlink: false
          }))
        ])
      }
      if (p.error) {
        setRsRunning(false)
        setRsError(p.error)
        rsCleanup()
      }
      if (p.done) {
        setRsRunning(false)
        setRsScanned(p.scanned || 0)
        rsCleanup()
      }
    })
    rsRef.current.off = off
    void api.remoteSearchStart(server, root, pattern, rsDepth, taskId).catch((err: unknown) => {
      setRsRunning(false)
      setRsError(err instanceof Error ? err.message : String(err))
      rsCleanup()
    })
  }

  const rsCancel = () => {
    if (rsRef.current.taskId) void api.remoteSearchCancel(rsRef.current.taskId).catch(() => {})
    rsCleanup()
    setRsRunning(false)
  }

  const rsClear = () => {
    rsCancel()
    setRsShowing(false)
    setRsHits([])
    setRsError(null)
    setRsScanned(0)
  }

  const rsClose = () => {
    rsCancel()
    setRsOpen(false)
    setRsShowing(false)
  }

  const rsJump = (entry: FileEntry) => {
    const dir = parentPath(entry.path)
    rsClose()
    pendingSelectRef.current = { side: 'remote', path: entry.path }
    navigate('remote', dir)
  }

  /** 拖出到系统：远端文件先下载到本机临时目录，再同步发起原生拖拽 */
  const downloadForDragOut = async (item: FileEntry, tempDir: string): Promise<string | null> => {
    const dest = dndLocalPath(tempDir, item.name)
    const taskId = crypto.randomUUID()
    transfers.upsert({
      id: taskId,
      name: `拖出准备 · ${item.name}`,
      direction: 'download',
      transferred: 0,
      total: item.size || 0,
      speed: 0,
      status: 'running',
      sourcePath: item.path,
      destPath: dest,
      server,
      canResume: false
    })
    const off = on(`transfer-progress-${taskId}`, (...args: unknown[]) => {
      const p = args[0] as { transferred: number; total: number; speed: number; status: string; message?: string }
      transfers.update(taskId, {
        transferred: p.transferred,
        total: p.total || 0,
        speed: p.speed || 0,
        status: p.status as never,
        message: p.message
      })
      if (p.status === 'done') setTimeout(() => transfers.remove(taskId), 8000)
    })
    try {
      // 拖出目标是自己管理的临时缓存目录，同名残留应直接替换
      await api.sftpDownload(
        server,
        item.path,
        dest,
        taskId,
        0,
        settings.transfers.concurrency,
        settings.transfers.preserveTimestamps,
        true
      )
      transfers.update(taskId, { status: 'done' })
      setTimeout(() => transfers.remove(taskId), 8000)
      return dest
    } catch (err) {
      transfers.update(taskId, {
        status: 'error',
        canResume: false,
        message: err instanceof Error ? err.message : String(err)
      })
      return null
    } finally {
      off()
    }
  }

  const nativeDragOut = async (side: Side, items: FileEntry[]) => {
    const files = items.filter((i) => i.kind !== 'dir').slice(0, DND_MAX_FILES)
    if (!files.length) {
      toast.warn('无法拖出', '请选择文件（暂不支持拖出文件夹）')
      return
    }
    if (side === 'local') {
      api.startDrag(files.map((f) => f.path))
      return
    }
    const { auto, needConfirm } = splitByAutoLimit(files)
    const accepted = [...auto]
    if (needConfirm.length) {
      const total = needConfirm.reduce((a, b) => a + (b.size || 0), 0)
      const ok = await askConfirm({
        title: '拖出前需要下载',
        message: `${needConfirm.length} 个文件较大（共 ${formatBytes(total)}），先下载到本机临时目录再拖出？`,
        confirmText: '下载并拖出'
      })
      if (ok) accepted.push(...needConfirm)
    }
    if (!accepted.length) return
    let tempDir = ''
    try {
      tempDir = await api.dndTempDir()
    } catch {
      toast.error('无法准备临时目录')
      return
    }
    const paths: string[] = []
    for (const f of accepted) {
      const p = await downloadForDragOut(f, tempDir)
      if (p) paths.push(p)
    }
    if (!paths.length) return
    const started = api.startDrag(paths)
    if (!started) {
      toast.info('已下载到本机临时目录', `拖拽手势已结束，请从 ${paths[0]} 再次拖出`)
    }
  }

  /**
   * 目标侧冲突预检 + 询问（单冲突单独问；多冲突一次问并应用到全部）。
   * 返回待处理条目（skip 已剔除、rename 已改名）以及用户是否确认覆盖。
   * overwrite 必须透传到传输层：否则“选覆盖”后仍可能走续传/跳过分支。
   */
  const resolveTargetConflicts = async (
    toSide: Side,
    targetPath: string,
    items: FileEntry[]
  ): Promise<{ items: FileEntry[]; overwrite: boolean }> => {
    if (!settings.transfers.confirmOverwrite) return { items, overwrite: true }
    const targetNames = new Set((toSide === 'local' ? local : remote)?.entries.map((e) => e.name) || [])
    const conflicts: FileEntry[] = []
    for (const item of items) {
      const dest = joinPath(targetPath, item.name)
      const exists = toSide === 'local' ? await api.localExists(dest) : await api.sftpExists(server, dest)
      if (exists) conflicts.push(item)
    }
    if (!conflicts.length) return { items, overwrite: false }
    if (conflicts.length === 1) {
      const first = conflicts[0]
      const choice = await askOverwrite({
        title: '目标已存在',
        message:
          first.kind === 'dir'
            ? `目标位置已存在文件夹「${first.name}」，请选择处理方式。`
            : `目标位置已存在「${first.name}」，请选择处理方式。`
      })
      if (choice === 'skip') return { items: items.filter((it) => it.path !== first.path), overwrite: false }
      if (choice === 'rename') {
        const nn = uniqueCopyName([...targetNames], first.name)
        return {
          items: items.map((it) => (it.path === first.path ? { ...it, name: nn } : it)),
          overwrite: false
        }
      }
      return { items, overwrite: true }
    }
    const choice = await askOverwrite({
      title: `目标已存在 ${conflicts.length} 项`,
      message: `目标位置已存在 ${conflicts.length} 项（如「${conflicts[0].name}」）。此选择将应用到全部冲突项。`
    })
    const conflictPaths = new Set(conflicts.map((c) => c.path))
    if (choice === 'skip')
      return { items: items.filter((it) => !conflictPaths.has(it.path)), overwrite: false }
    if (choice === 'rename') {
      const renamed = new Map<string, string>()
      for (const c of conflicts) {
        const nn = uniqueCopyName([...targetNames], c.name)
        targetNames.add(nn)
        renamed.set(c.path, nn)
      }
      return {
        items: items.map((it) => (renamed.has(it.path) ? { ...it, name: renamed.get(it.path)! } : it)),
        overwrite: false
      }
    }
    return { items, overwrite: true }
  }

  /**
   * 同侧拖拽移动：先由 planMove 过滤自身/子目录/同目录，再预检目标冲突。
   * 同名文件夹一律跳过（不合并、不删除）；同名文件按用户选择跳过/重命名/覆盖。
   * 每项独立执行，失败项保留原位，最后统一刷新并选中目标文件夹。
   */
  const moveItems = async (side: Side, items: FileEntry[], targetDir: string) => {
    const plan = planMove(
      items.map((i) => ({ path: i.path, name: i.name, kind: i.kind })),
      targetDir
    )
    if (!plan.moves.length) {
      const first = plan.skipped[0]
      toast.warn('无法移动', first ? moveSkipMessage(first.reason, first.name) : '请拖到文件夹上')
      return
    }

    const currentPath = getPath(side)
    const skipMsgs = plan.skipped.map((s) => moveSkipMessage(s.reason, s.name))
    const ops = plan.moves.map((m) => ({ ...m }))
    const panel = side === 'local' ? local : remote
    let targetNames: string[] =
      panel && normalizePath(currentPath) === normalizePath(targetDir)
        ? panel.entries.map((e) => e.name)
        : []
    if (!targetNames.length) {
      try {
        const listed = (side === 'local' ? await api.localList(targetDir) : await api.sftpList(server, targetDir)) as FileEntry[]
        targetNames = Array.isArray(listed) ? listed.map((e) => e.name) : []
      } catch {
        targetNames = []
      }
    }

    const statOf = async (p: string): Promise<FileEntry | null> => {
      try {
        const st = side === 'local' ? await api.localStat(p) : await api.sftpStat(server, p)
        return (st as FileEntry) || null
      } catch {
        return null
      }
    }
    const existsAt = async (p: string): Promise<boolean> => {
      try {
        return side === 'local' ? await api.localExists(p) : await api.sftpExists(server, p)
      } catch {
        return false
      }
    }

    const dirConflicts = new Set<string>()
    const fileConflicts: typeof ops = []
    for (const op of ops) {
      if (!(await existsAt(op.to))) continue
      const meta = await statOf(op.to)
      if (meta?.kind === 'dir' || op.kind === 'dir' || !meta) {
        dirConflicts.add(op.from)
        skipMsgs.push(
          meta?.kind === 'dir'
            ? `「${op.name}」在目标位置已有同名文件夹，为避免合并已跳过`
            : `「${op.name}」与目标位置的现有项冲突，已跳过`
        )
      } else {
        fileConflicts.push(op)
      }
    }

    let overwriteAll = false
    const fileSkips = new Set<string>()
    if (fileConflicts.length) {
      if (!settings.transfers.confirmOverwrite) {
        overwriteAll = true
      } else {
        const choice = await askOverwrite({
          title: fileConflicts.length === 1 ? '目标已存在' : `目标已存在 ${fileConflicts.length} 项`,
          message:
            (fileConflicts.length === 1
              ? `目标位置已存在「${fileConflicts[0].name}」，请选择处理方式。`
              : `目标位置已存在 ${fileConflicts.length} 个同名文件，此选择将应用到全部冲突项。`) +
            (dirConflicts.size ? ' 同名文件夹会跳过，不会合并或覆盖。' : '')
        })
        if (choice === 'skip') {
          for (const c of fileConflicts) fileSkips.add(c.from)
        } else if (choice === 'rename') {
          const pool = [...targetNames, ...ops.map((o) => o.name)]
          for (const c of fileConflicts) {
            const nn = uniqueCopyName(pool, c.name)
            pool.push(nn)
            c.name = nn
            c.to = joinPath(targetDir, nn)
          }
        } else {
          overwriteAll = true
        }
      }
    }

    const prepared = ops.filter((o) => !dirConflicts.has(o.from) && !fileSkips.has(o.from))
    if (!prepared.length) {
      toast.warn('未移动任何项', skipMsgs[0] || '目标位置不可用')
      return
    }

    bumpSuppress(2000)
    let moved = 0
    let failed = 0
    let firstErr = ''
    for (const op of prepared) {
      const overwrite = op.kind !== 'dir' && overwriteAll
      if (side === 'local') {
        try {
          await api.localMove(op.from, op.to, overwrite)
          moved++
        } catch (err) {
          failed++
          if (!firstErr) firstErr = err instanceof Error ? err.message : String(err)
        }
        continue
      }

      const taskId = crypto.randomUUID()
      transfers.upsert({
        id: taskId,
        name: `移动 · ${op.name}`,
        direction: 'move',
        transferred: 0,
        total: 0,
        speed: 0,
        status: 'running',
        message: '正在移动…',
        sourcePath: op.from,
        destPath: op.to,
        server,
        canResume: false
      })
      const off = on(`transfer-progress-${taskId}`, (...args: unknown[]) => {
        const p = args[0] as { transferred: number; total: number; status: string; speed?: number; message?: string }
        transfers.update(taskId, {
          transferred: p.transferred,
          total: p.total || 0,
          speed: p.speed || 0,
          status: p.status as never,
          message: p.message
        })
      })
      try {
        await api.sftpMove(server, op.from, op.to, taskId, overwrite)
        moved++
        const cur = useTransferStore.getState().transfers.find((t) => t.id === taskId)
        if (cur && cur.status === 'running') {
          transfers.update(taskId, { status: 'done', message: '移动完成' })
        }
        setTimeout(() => transfers.remove(taskId), 1800)
      } catch (err) {
        failed++
        const msg = err instanceof Error ? err.message : String(err)
        if (!firstErr) firstErr = msg
        transfers.update(taskId, { status: 'error', message: msg, canResume: false })
      } finally {
        off()
      }
    }

    bumpSuppress(2000)
    await loadDir(side, currentPath, { silent: true })
    if (moved) {
      setSelection(side, new Set([targetDir]), targetDir)
      requestAnimationFrame(() => scrollEntryIntoView(side, targetDir))
    }

    const skipped = skipMsgs.length
    if (failed) {
      toast.error(
        '移动未全部完成',
        `已移动 ${moved} 项，失败 ${failed} 项${skipped ? `，跳过 ${skipped} 项` : ''}。失败项仍在原位置。${
          firstErr ? ` ${firstErr}` : ''
        }`
      )
    } else if (moved) {
      toast.success(`已移动 ${moved} 项${skipped ? `，跳过 ${skipped} 项` : ''}`)
    } else {
      toast.warn('未移动任何项', skipMsgs[0] || '目标位置不可用')
    }
  }

  const transferItems = async (fromSide: Side, items: FileEntry[]) => {
    const toSide: Side = fromSide === 'local' ? 'remote' : 'local'
    const targetPath = getPath(toSide)
    if (!targetPath) return
    const skipLinks = items.filter((i) => i.isSymlink || i.kind === 'symlink')
    const real = items.filter((i) => !i.isSymlink && i.kind !== 'symlink')
    if (skipLinks.length) toast.warn('已跳过（符号链接/结点）')
    if (!real.length) return

    const resolved = await resolveTargetConflicts(toSide, targetPath, real)
    const toTransfer = resolved.items
    if (!toTransfer.length) return

    bumpSuppress(2000)
    const concurrency = Math.max(1, Math.min(10, settings.transfers.concurrency || 3))
    const preserve = settings.transfers.preserveTimestamps
    const direction: 'upload' | 'download' = fromSide === 'local' ? 'upload' : 'download'

    // 整批先入队：只把「正在跑的 K 条」放进队列，会让用户看不到还剩多少，
    // 也没法在开跑前反悔。排队项由 runTransferQueue 按并发拉取。
    const staged = toTransfer.map((item) => {
      const id = crypto.randomUUID()
      transfers.upsert({
        id,
        name: item.name,
        direction,
        transferred: 0,
        total: item.size || 0,
        speed: 0,
        status: 'queued',
        sourcePath: item.path,
        destPath: joinPath(targetPath, item.name),
        server,
        preserveMtime: preserve,
        started: false
      })
      return { id, item }
    })
    const stagedById = new Map<string, FileEntry>(staged.map((s) => [s.id, s.item]))
    /**
     * 自动收起已完成的行。整批还没跑完时保留：列表是「整批 N%」的分母，
     * 提前删掉已完成项会让进度条倒退，看起来像传输失败。
     */
    const scheduleAutoRemove = (taskId: string) => {
      const attempt = (delay: number) => {
        setTimeout(() => {
          const busy = useTransferStore
            .getState()
            .transfers.some((t) => t.status === 'running' || t.status === 'queued' || t.status === 'paused')
          // 整批仍在推进就等下一拍，别让分母缩水；批次空闲后 4s 内收走
          if (busy) {
            attempt(4000)
            return
          }
          transfers.remove(taskId)
        }, delay)
      }
      attempt(8000)
    }

    const startOne = async (taskId: string) => {
      const item = stagedById.get(taskId)
      // 排队期间被取消/移除：不启动，连接上不产生任何请求
      const queued = useTransferStore.getState().transfers.find((t) => t.id === taskId)
      if (!item || !queued) return
      bumpSuppress(2000)
      const dest = queued.destPath || joinPath(targetPath, item.name)
      transfers.update(taskId, { status: 'running', started: true })
      const off = on(`transfer-progress-${taskId}`, (...args: unknown[]) => {
        const p = args[0] as {
          transferred: number
          total: number
          speed: number
          status: string
          message?: string
        }
        transfers.update(taskId, {
          transferred: p.transferred,
          total: p.total || 0,
          speed: p.speed || 0,
          status: p.status as never,
          message: p.message
        })
        if (p.status === 'done') scheduleAutoRemove(taskId)
      })
      try {
        if (fromSide === 'local') {
          await api.sftpUpload(
            server,
            item.path,
            dest,
            taskId,
            0,
            preserve,
            concurrency,
            resolved.overwrite
          )
        } else {
          await api.sftpDownload(
            server,
            item.path,
            dest,
            taskId,
            0,
            concurrency,
            preserve,
            resolved.overwrite
          )
        }
        const cur = useTransferStore.getState().transfers.find((t) => t.id === taskId)
        if (cur && cur.status === 'running') {
          transfers.update(taskId, { status: 'done' })
          scheduleAutoRemove(taskId)
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (!msg.includes('CANCELLED')) {
          transfers.update(taskId, { status: 'error', message: msg, canResume: true })
        }
      } finally {
        off()
      }
    }

    try {
      await runTransferQueue(
        staged.map((s) => s.id),
        {
          concurrency,
          stateOf: (id) => {
            const t = useTransferStore.getState().transfers.find((x) => x.id === id)
            return t ? t.status : null
          },
          start: startOne
        }
      )
    } finally {
      bumpSuppress(600)
      void loadDir(toSide, targetPath, { silent: true })
      if (fromSide === 'local') void loadDir('local', getPath('local'), { silent: true })
      else void loadDir('remote', getPath('remote'), { silent: true })
    }
  }

  const deleteItems = async (side: Side, items: FileEntry[]) => {
    if (!items.length) return
    const names =
      items.length === 1
        ? `「${items[0].name}」`
        : `${items.length} 项\n${items
            .slice(0, 5)
            .map((i) => i.name)
            .join('\n')}${items.length > 5 ? `\n… 等 ${items.length} 项` : ''}`
    const ok = await askConfirm({
      title: '删除',
      message: `确定要删除 ${names} 吗？`,
      confirmText: '删除',
      danger: true
    })
    if (!ok) return

    let failed = 0
    for (const item of items) {
      const taskId = crypto.randomUUID()
      transfers.upsert({
        id: taskId,
        name: item.name,
        direction: 'delete',
        transferred: 0,
        total: 0,
        speed: 0,
        status: 'running',
        message: item.path
      })
      const off = on(`transfer-progress-${taskId}`, (...args: unknown[]) => {
        const p = args[0] as { transferred: number; total: number; status: string; message?: string }
        transfers.update(taskId, {
          transferred: p.transferred,
          total: p.total || 0,
          status: p.status as never,
          message: p.message
        })
        if (p.status === 'done') setTimeout(() => transfers.remove(taskId), 2000)
      })
      try {
        if (side === 'local') await api.localRemove(item.path, taskId)
        else await api.sftpRemove(server, item.path, taskId)
        const cur = useTransferStore.getState().transfers.find((t) => t.id === taskId)
        if (cur && cur.status === 'running') {
          transfers.update(taskId, { status: 'done' })
          setTimeout(() => transfers.remove(taskId), 2000)
        }
      } catch (err) {
        failed++
        transfers.update(taskId, { status: 'error', message: err instanceof Error ? err.message : String(err) })
      } finally {
        off()
      }
    }
    const panel = side === 'local' ? local : remote
    if (panel) setSelection(side, new Set())
    refreshSide(side)
    if (!failed) toast.success(`已删除 ${items.length} 项`)
    else toast.error(`删除完成，${failed} 项失败`)
  }

  const copySelection = (side: Side) => {
    const panel = side === 'local' ? local : remote
    if (!panel) return
    const items = panel.entries.filter((e) => panel.selection.has(e.path))
    if (!items.length) {
      toast.warn('请先在文件列表中选择要复制的内容')
      return
    }
    useClipStore.getState().setClip({
      side,
      server: side === 'remote' ? server : undefined,
      items
    })
    toast.success(`已复制 ${items.length} 项`)
  }

  const paste = async (side: Side) => {
    const clip = getClip()
    if (!clip || !clip.items.length) {
      toast.warn('剪贴板为空')
      return
    }
    const targetPath = getPath(side)
    if (!targetPath) return
    bumpSuppress(2000)

    // Cross-connection: source remote server !== current tab server
    if (clip.side === 'remote' && clip.server && clip.server.id !== server.id) {
      let ok = 0
      let fail = 0
      const crossItems = clip.items.filter((i) => !i.isSymlink && i.kind !== 'symlink')
      const pasteResolved = await resolveTargetConflicts(side, targetPath, crossItems)
      const itemsToPaste = pasteResolved.items
      if (!itemsToPaste.length) return
      for (const item of itemsToPaste) {
        const dest = joinPath(targetPath, item.name)
        if (side === 'local') {
          const taskId = crypto.randomUUID()
          transfers.upsert({
            id: taskId,
            name: item.name,
            direction: 'download',
            transferred: 0,
            total: item.size || 0,
            speed: 0,
            status: 'running',
            sourcePath: item.path,
            destPath: dest
          })
          const off = on(`transfer-progress-${taskId}`, (...args: unknown[]) => {
            const p = args[0] as { transferred: number; total: number; status: string; speed?: number }
            transfers.update(taskId, {
              transferred: p.transferred,
              total: p.total || 0,
              status: p.status as never,
              speed: p.speed || 0
            })
            if (p.status === 'done') setTimeout(() => transfers.remove(taskId), 3000)
          })
          try {
            await api.sftpDownload(
              clip.server,
              item.path,
              dest,
              taskId,
              0,
              undefined,
              settings.transfers.preserveTimestamps,
              pasteResolved.overwrite
            )
            ok++
          } catch (err) {
            fail++
            transfers.update(taskId, {
              status: 'error',
              canResume: true,
              message: err instanceof Error ? err.message : String(err)
            })
          } finally {
            off()
          }
        } else {
          // remote A → remote B via local relay temp
          bumpSuppress(2000)
          const tmpName = `shelflux-relay-${crypto.randomUUID()}-${item.name}`
          const tmp = `/tmp/${tmpName}`
          const taskId = crypto.randomUUID()
          transfers.upsert({
            id: taskId,
            name: item.name,
            direction: 'download',
            transferred: 0,
            total: item.size || 0,
            speed: 0,
            status: 'running'
          })
          try {
            await api.sftpDownload(
              clip.server,
              item.path,
              tmp,
              taskId,
              0,
              undefined,
              settings.transfers.preserveTimestamps,
              true
            )
            transfers.update(taskId, { status: 'done' })
            setTimeout(() => transfers.remove(taskId), 1500)

            const tid2 = crypto.randomUUID()
            transfers.upsert({
              id: tid2,
              name: item.name,
              direction: 'upload',
              transferred: 0,
              total: item.size || 0,
              speed: 0,
              status: 'running',
              server,
              sourcePath: tmp,
              destPath: dest
            })
            await api.sftpUpload(
              server,
              tmp,
              dest,
              tid2,
              0,
              settings.transfers.preserveTimestamps,
              undefined,
              pasteResolved.overwrite
            )
            transfers.update(tid2, { status: 'done' })
            setTimeout(() => transfers.remove(tid2), 1500)
            ok++
          } catch (err) {
            fail++
            const msg = err instanceof Error ? err.message : String(err)
            toast.error(`跨连接粘贴失败：${item.name}`, msg)
          } finally {
            await api.localRemove(tmp).catch(() => {})
          }
        }
      }
      await refreshSide(side)
      if (ok) toast.success(`已跨连接粘贴 ${ok} 项`)
      if (fail) toast.error(`${fail} 项失败`)
      return
    }

    // Cross-side, same connection (or local clipboard → remote of any tab)
    if (clip.side !== side) {
      bumpSuppress(2000)
      // Local clipboard can transfer into this tab's remote (and vice versa)
      if (clip.side === 'local') {
        // treat as upload/download against THIS tab's server using stored item paths
        const localItems = clip.items.filter((i) => !i.isSymlink && i.kind !== 'symlink')
        if (localItems.length !== clip.items.length) toast.warn('已跳过（符号链接/结点）')
        if (!localItems.length) return
        // 与普通传输一致：先做目标冲突预检，skip/rename 由用户决定，overwrite 透传到传输层
        const uploadResolved = await resolveTargetConflicts(side, targetPath, localItems)
        const toUpload = uploadResolved.items
        if (!toUpload.length) return
        let ok = 0
        for (const item of toUpload) {
          const dest = joinPath(targetPath, item.name)
          const taskId = crypto.randomUUID()
          transfers.upsert({
            id: taskId,
            name: item.name,
            direction: 'upload',
            transferred: 0,
            total: item.size || 0,
            speed: 0,
            status: 'running',
            sourcePath: item.path,
            destPath: dest,
            server,
            preserveMtime: settings.transfers.preserveTimestamps
          })
          const off = on(`transfer-progress-${taskId}`, (...args: unknown[]) => {
            const p = args[0] as { transferred: number; total: number; status: string; speed?: number }
            transfers.update(taskId, {
              transferred: p.transferred,
              total: p.total || 0,
              status: p.status as never,
              speed: p.speed || 0
            })
            if (p.status === 'done') setTimeout(() => transfers.remove(taskId), 3000)
          })
          try {
            await api.sftpUpload(
              server,
              item.path,
              dest,
              taskId,
              0,
              settings.transfers.preserveTimestamps,
              Math.max(1, Math.min(10, settings.transfers.concurrency || 3)),
              uploadResolved.overwrite
            )
            ok++
          } catch (err) {
            transfers.update(taskId, {
              status: 'error',
              canResume: true,
              message: err instanceof Error ? err.message : String(err)
            })
          } finally {
            off()
          }
        }
        await refreshSide(side)
        if (ok) toast.success(`已粘贴 ${ok} 项到远端`)
        return
      }
      // remote → local same connection
      await transferItems(clip.side, clip.items)
      return
    }

    // same side copy — 统一冲突预检（与传输一致）+ 入队显示进度
    let done = 0
    const copyItems = clip.items.filter((i) => !i.isSymlink && i.kind !== 'symlink')
    const copyResolved = await resolveTargetConflicts(side, targetPath, copyItems)
    const toCopy = copyResolved.items
    for (const item of toCopy) {
      let destName = item.name
      const dest = joinPath(targetPath, destName)
      const taskId = crypto.randomUUID()
      transfers.upsert({
        id: taskId,
        name: item.name,
        direction: 'copy',
        transferred: 0,
        total: item.size || 0,
        speed: 0,
        status: 'running',
        message: dest,
        sourcePath: item.path,
        destPath: dest
      })
      try {
        // For remote same-side copy across different servers, use relay
        if (side === 'remote' && clip.server && clip.server.id !== server.id) {
          const tmp = `/tmp/shelflux-relay-${crypto.randomUUID()}-${item.name}`
          // 临时文件路径唯一，但语义上仍是“允许写入缓存目标”；上传目标则必须
          // 带上用户对冲突的选择，否则“跳过/改名”会在最后一跳被覆盖。
          await api.sftpDownload(
            clip.server,
            item.path,
            tmp,
            taskId,
            0,
            undefined,
            settings.transfers.preserveTimestamps,
            true
          )
          await api.sftpUpload(
            server,
            tmp,
            dest,
            taskId,
            0,
            settings.transfers.preserveTimestamps,
            Math.max(1, Math.min(10, settings.transfers.concurrency || 3)),
            copyResolved.overwrite
          )
          await api.localRemove(tmp).catch(() => {})
        } else if (side === 'local') {
          await api.localCopy(item.path, dest, copyResolved.overwrite)
        } else {
          await api.sftpCopy(server, item.path, dest, undefined, copyResolved.overwrite)
        }
        transfers.update(taskId, { status: 'done', transferred: item.size || 0, total: item.size || 0 })
        setTimeout(() => transfers.remove(taskId), 8000)
        done++
      } catch (err) {
        transfers.update(taskId, {
          status: 'error',
          canResume: false,
          message: err instanceof Error ? err.message : String(err)
        })
        toast.error('复制失败', err instanceof Error ? err.message : String(err))
      }
    }
    refreshSide(side)
    if (done) toast.success(`已粘贴 ${done} 项`)
  }

  /** 远端文件打开：下载过程进入全局队列（可见进度/可暂停/可取消），完成后交给系统应用并自动同步保存 */
  const openRemoteWithProgress = async (item: FileEntry, program?: string) => {
    const LARGE_OPEN_BYTES = 100 * 1024 * 1024
    if ((item.size || 0) > LARGE_OPEN_BYTES) {
      const ok = await askConfirm({
        title: '文件较大',
        message: `「${item.name}」约 ${formatBytes(item.size)}，需要先下载到本地再打开。是否继续？`,
        confirmText: '下载并打开'
      })
      if (!ok) return
    }
    const taskId = crypto.randomUUID()
    transfers.upsert({
      id: taskId,
      name: item.name,
      direction: 'download',
      transferred: 0,
      total: item.size || 0,
      speed: 0,
      status: 'running',
      sourcePath: item.path,
      destPath: '缓存（打开）',
      server,
      preserveMtime: true,
      canResume: false
    })
    const off = on(`transfer-progress-${taskId}`, (...args: unknown[]) => {
      const p = args[0] as { transferred: number; total: number; speed: number; status: string }
      transfers.update(taskId, {
        transferred: p.transferred,
        total: p.total || 0,
        speed: p.speed || 0,
        status: p.status as never
      })
      if (p.status === 'done') setTimeout(() => transfers.remove(taskId), 3000)
    })
    try {
      if (program) await api.openRemoteFileWith(server, item.path, '', program, taskId)
      else await api.openRemoteFile(server, item.path, undefined, taskId)
      transfers.update(taskId, { status: 'done' })
      setTimeout(() => transfers.remove(taskId), 3000)
      toast.success('已打开', `${item.name}：保存后将自动同步到服务器`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('CANCELLED')) {
        transfers.update(taskId, { status: 'cancelled' })
        setTimeout(() => transfers.remove(taskId), 3000)
        toast.warn('已取消打开', item.name)
      } else {
        transfers.update(taskId, { status: 'error', message: msg })
        toast.error('打开失败', friendlyNetError(msg))
      }
    } finally {
      off()
    }
  }

  const openItem = async (side: Side, item: FileEntry) => {
    if (item.kind === 'dir') {
      navigate(side, item.path)
      return
    }
    try {
      if (side === 'local') {
        const ext = extKeyOf(item.name)
        const app = settings.defaultApps[ext]
        if (app) {
          await openFileWithProgram(side, item, app)
        } else {
          const r = await api.openWithDefaultApp(item.path)
          if (!r?.ok) {
            toast.error(
              '无法打开文件',
              `${r?.message || '系统没有可打开该类型的应用'}。可在「设置 › 默认应用」中指定打开方式`
            )
          }
        }
      } else {
        const ext = extKeyOf(item.name)
        const app = settings.defaultApps[ext]
        await openRemoteWithProgress(item, app || undefined)
      }
    } catch (err) {
      toast.error('打开失败', err instanceof Error ? err.message : String(err))
    }
  }

  const uniqueDefaultName = (existing: string[], kind: 'folder' | 'file'): string => {
    if (kind === 'folder') {
      const base = '新建文件夹'
      if (!existing.includes(base)) return base
      let i = 2
      while (existing.includes(`${base} ${i}`)) i++
      return `${base} ${i}`
    }
    const base = '新建文件'
    const ext = '.txt'
    const first = `${base}${ext}`
    if (!existing.includes(first)) return first
    let i = 2
    while (existing.includes(`${base} ${i}${ext}`)) i++
    return `${base} ${i}${ext}`
  }

  const onCreate = async (side: Side, kind: 'folder' | 'file' | 'symlink') => {
    const dir = getPath(side)
    if (!dir) return
    const panel = side === 'local' ? local : remote
    const existing = (panel?.entries || []).map((e) => e.name)
    const setPanel = side === 'local' ? setLocal : setRemote

    const optimisticInsert = (name: string, isDir: boolean) => {
      const fullPath = joinPath(dir, name)
      const ghost: FileEntry = {
        name,
        path: fullPath,
        kind: isDir ? 'dir' : 'file',
        size: 0,
        modified: Math.floor(Date.now() / 1000),
        permissions: isDir ? 0o755 : 0o644,
        isSymlink: false
      }
      setPanel((p) => {
        if (!p) return p
        if (p.entries.some((e) => e.path === fullPath)) {
          return { ...p, renaming: fullPath, selection: new Set([fullPath]), lastAnchor: fullPath }
        }
        return {
          ...p,
          entries: [...p.entries, ghost],
          renaming: fullPath,
          selection: new Set([fullPath]),
          lastAnchor: fullPath,
          loading: false
        }
      })
      return fullPath
    }

    if (kind === 'folder') {
      const name = uniqueDefaultName(existing, 'folder')
      const fullPath = joinPath(dir, name)
      // Insert immediately so the row appears without a full-list reload
      optimisticInsert(name, true)
      try {
        if (side === 'local') await api.localMkdir(fullPath)
        else await api.sftpMkdir(server, fullPath)
        // Quiet refresh after create; renaming already set
        void loadDir(side, dir, { silent: true })
      } catch (err) {
        toast.error('创建失败', err instanceof Error ? err.message : String(err))
        setPanel((p) =>
          p ? { ...p, renaming: null, entries: p.entries.filter((e) => e.path !== fullPath) } : p
        )
        void loadDir(side, dir, { silent: true })
      }
    } else if (kind === 'file') {
      const name = uniqueDefaultName(existing, 'file')
      const fullPath = joinPath(dir, name)
      optimisticInsert(name, false)
      try {
        if (side === 'local') await api.localCreateFile(fullPath)
        else await api.sftpCreateFile(server, fullPath)
        void loadDir(side, dir, { silent: true })
      } catch (err) {
        toast.error('创建失败', err instanceof Error ? err.message : String(err))
        setPanel((p) =>
          p ? { ...p, renaming: null, entries: p.entries.filter((e) => e.path !== fullPath) } : p
        )
        void loadDir(side, dir, { silent: true })
      }
    } else {
      if (side === 'local') {
        toast.warn('仅远端支持')
        return
      }
      const name = await askPrompt({ title: '创建符号链接', message: '链接名称', placeholder: 'link' })
      if (!name) return
      const target = await askPrompt({ title: '创建符号链接', message: '链接目标路径', placeholder: '/path/to/target' })
      if (!target) return
      try {
        const fullPath = joinPath(dir, name)
        await api.sftpSymlink(server, target, fullPath)
        pendingRenameRef.current = fullPath
        await loadDir(side, dir, { silent: true })
      } catch (err) {
        toast.error('创建失败', err instanceof Error ? err.message : String(err))
      }
    }
  }

  const [info, setInfo] = useState<{ side: Side; items: FileEntry[] } | null>(null)

  const openInfo = (side: Side, item: FileEntry) => {
    const sel = getSelectedItems(side)
    const items = sel.some((e) => e.path === item.path) ? sel : [item]
    setInfo({ side, items })
  }

  /** 压缩选中项（或右键项）为 .zip / .tar.gz；本地用 zip/tar，远端用远端命令 */
  const compressSelection = async (side: Side, item: FileEntry) => {
    const sel = getSelectedItems(side)
    const items = sel.length ? sel : [item]
    const dir = getPath(side)
    if (!items.length || !dir) return
    const stamp = new Date().toISOString().slice(0, 10)
    const base = items.length === 1 ? items[0].name : `archive-${stamp}`
    const def = `${base}${side === 'remote' ? '.tar.gz' : '.zip'}`
    const name = await askPrompt({
      title: '压缩为归档',
      message: '文件名（支持 .zip / .tar.gz）',
      defaultValue: def,
      placeholder: 'backup.zip'
    })
    const v = (name || '').trim()
    if (!v) return
    if (!isArchiveName(v)) {
      toast.error('不支持的归档格式', '请使用 .zip / .tar.gz / .tgz')
      return
    }
    const dest = joinPath(dir, v)
    const names = items.map((e) => e.name)
    const taskId = crypto.randomUUID()
    transfers.upsert({
      id: taskId,
      name: v,
      direction: 'archive',
      transferred: 0,
      total: 0,
      speed: 0,
      status: 'running',
      sourcePath: dir,
      destPath: dest,
      server,
      canResume: false
    })
    try {
      if (side === 'local') await api.archiveLocalCreate(dir, names, dest)
      else await api.archiveRemoteCreate(server, dir, names, dest)
      transfers.update(taskId, { status: 'done' })
      setTimeout(() => transfers.remove(taskId), 5000)
      refreshSide(side)
      toast.success('压缩完成', v)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      transfers.update(taskId, { status: 'error', message: msg })
      setTimeout(() => transfers.remove(taskId), 8000)
      toast.error('压缩失败', msg)
    }
  }

  /** 解压当前目录中的归档文件 */
  const extractArchive = async (side: Side, item: FileEntry) => {
    const dir = getPath(side)
    if (!dir) return
    const taskId = crypto.randomUUID()
    transfers.upsert({
      id: taskId,
      name: item.name,
      direction: 'archive',
      transferred: 0,
      total: 0,
      speed: 0,
      status: 'running',
      sourcePath: item.path,
      destPath: dir,
      server,
      canResume: false
    })
    try {
      if (side === 'local') await api.archiveLocalExtract(item.path, dir)
      else await api.archiveRemoteExtract(server, item.path, dir)
      transfers.update(taskId, { status: 'done' })
      setTimeout(() => transfers.remove(taskId), 5000)
      refreshSide(side)
      toast.success('解压完成', item.name)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      transfers.update(taskId, { status: 'error', message: msg })
      setTimeout(() => transfers.remove(taskId), 8000)
      toast.error('解压失败', msg)
    }
  }

  const getSelectedItems = (side: Side): FileEntry[] => {
    const panel = side === 'local' ? localRef.current : remoteRef.current
    if (!panel) return []
    return panel.entries.filter((e) => panel.selection.has(e.path))
  }

  const buildPanelMenu = (side: Side, item?: FileEntry): ContextMenuItem[] => {
    const items: ContextMenuItem[] = []
    if (!item) {
      items.push(
        { label: '新建文件夹', action: () => onCreate(side, 'folder') },
        { label: '新建文件', action: () => onCreate(side, 'file') },
        { label: '创建符号链接...', action: () => onCreate(side, 'symlink'), disabled: side === 'local' },
        { divider: true },
        {
          label: '复制当前路径',
          action: () => {
            api.copyToClipboard(getPath(side))
            toast.success('已复制路径')
          }
        },
        { divider: true },
        { label: '粘贴', action: () => paste(side), disabled: !getClip() },
        { divider: true },
        { label: '刷新', action: () => refreshSide(side) }
      )
    } else if (item.kind === 'dir') {
      items.push(
        { label: '打开', action: () => openItem(side, item) },
        { label: '传输到对面', action: () => transferItems(side, getSelectedItems(side).length ? getSelectedItems(side) : [item]) },
        { label: '压缩为归档…', action: () => compressSelection(side, item) },
        { divider: true },
        { label: '复制', action: () => copySelection(side) },
        {
          label: '复制路径',
          action: () => {
            api.copyToClipboard(item.path)
            toast.success('已复制路径')
          }
        },
        { divider: true },
        {
          label: '重命名',
          action: () => {
            const setPanel = side === 'local' ? setLocal : setRemote
            setPanel((p) => (p ? { ...p, renaming: item.path } : p))
          }
        },
        { label: '属性与权限…', action: () => openInfo(side, item) },
        { divider: true },
        { label: '粘贴', action: () => paste(side), disabled: !getClip() },
        { divider: true },
        { label: '新建文件夹', action: () => {
            navigate(side, item.path)
            setTimeout(() => onCreate(side, 'folder'), 100)
          } },
        { label: '新建文件', action: () => {
            navigate(side, item.path)
            setTimeout(() => onCreate(side, 'file'), 100)
          } },
        { label: '创建符号链接...', action: () => {
            navigate(side, item.path)
            setTimeout(() => onCreate(side, 'symlink'), 100)
          }, disabled: side === 'local' },
        { divider: true },
        { label: '刷新', action: () => refreshSide(side) },
        { divider: true },
        {
          label: '删除',
          danger: true,
          action: () => {
            const sel = getSelectedItems(side)
            deleteItems(side, sel.length ? sel : [item])
          }
        }
      )
    } else {
      items.push(
        { label: '打开', action: () => openItem(side, item) },
        {
          label: '打开方式',
          submenu: buildOpenWith(side, item)
        },
        { label: '预览', action: () => setQuickLook({ side, path: item.path }) },
        { divider: true },
        { label: '传输到对面', action: () => {
            const sel = getSelectedItems(side)
            transferItems(side, sel.length ? sel : [item])
          } },
        {
          label: '重命名',
          action: () => {
            const setPanel = side === 'local' ? setLocal : setRemote
            setPanel((p) => (p ? { ...p, renaming: item.path } : p))
          }
        },
        {
          label: '批量重命名',
          disabled: getSelectedItems(side).filter((e) => e.kind !== 'dir').length < 2,
          action: () => openBatchRename(side)
        },
        {
          label: '校验和',
          action: () => {
            const sel = getSelectedItems(side).filter((e) => e.kind !== 'dir')
            openChecksum(side, sel.length > 1 ? sel : [item])
          }
        },
        { label: '压缩为归档…', action: () => compressSelection(side, item) },
        ...(isArchiveName(item.name)
          ? [{ label: '解压到当前目录', action: () => extractArchive(side, item) }]
          : []),
        { label: '属性与权限…', action: () => openInfo(side, item) },
        { divider: true },
        { label: '复制', action: () => copySelection(side) },
        {
          label: '复制路径',
          action: () => {
            api.copyToClipboard(item.path)
            toast.success('已复制路径')
          }
        },
        {
          label: '复制为',
          action: async () => {
            const dir = parentPath(item.path)
            const panel = side === 'local' ? local : remote
            const existing = panel?.entries.map((x) => x.name) || []
            let destName = item.name
            let overwrite = false
            if (existing.includes(destName)) {
              const choice = await askOverwrite({
                title: '目标已存在',
                message: `目标位置已存在「${destName}」，请选择处理方式。`
              })
              if (choice === 'skip') return
              if (choice === 'rename') destName = uniqueCopyName(existing, item.name)
              else overwrite = true
            }
            try {
              if (side === 'local') await api.localCopy(item.path, joinPath(dir, destName), overwrite)
              else await api.sftpCopy(server, item.path, joinPath(dir, destName), undefined, overwrite)
              refreshSide(side)
              toast.success('已复制')
            } catch (err) {
              toast.error('复制失败', err instanceof Error ? err.message : String(err))
            }
          }
        },
        ...(item.isSymlink && side === 'remote'
          ? [
              {
                label: '复制链接目标',
                action: async () => {
                  try {
                    const t = await api.sftpReadlink(server, item.path)
                    await api.copyToClipboard(t)
                    toast.success('已复制链接目标')
                  } catch (err) {
                    toast.error('读取链接失败', err instanceof Error ? err.message : String(err))
                  }
                }
              }
            ]
          : []),
        { divider: true },
        { label: '粘贴', action: () => paste(side), disabled: !getClip() },
        { divider: true },
        { label: '创建符号链接...', action: () => onCreate(side, 'symlink'), disabled: side === 'local' },
        {
          label: '删除',
          danger: true,
          action: () => {
            const sel = getSelectedItems(side)
            deleteItems(side, sel.length ? sel : [item])
          }
        }
      )
    }
    return items
  }

  const panelContext = (side: Side, e: React.MouseEvent, item?: FileEntry) => {
    const items = buildPanelMenu(side, item)
    showContextMenu(e, items)
    lastMenuRef.current = { x: e.clientX, y: e.clientY, items, rebuild: () => buildPanelMenu(side, item) }
    // 冷缓存兜底：先给出「正在加载」，探测结果到达后原地刷新子菜单
    if (item?.kind === 'file') {
      const ext = extKeyOf(item.name)
      if (ext && !hasCachedOpenWithApps(ext)) void loadOpenWithApps(ext)
    }
  }

  const openFileWithProgram = async (side: Side, item: FileEntry, programPath: string) => {
    // 远端文件与双击「打开」走同一条队列：可见进度、可取消、可续传，大文件先确认
    if (side === 'remote') {
      await openRemoteWithProgress(item, programPath)
      return
    }
    try {
      await api.openWithProgram(item.path, programPath)
      toast.success('已打开', appNameOf(programPath))
    } catch (err) {
      toast.error('打开失败', err instanceof Error ? err.message : String(err))
    }
  }

  /** 选择应用；remember=true 时写入该扩展名的默认打开方式 */
  const chooseAppFor = async (side: Side, item: FileEntry, remember: boolean) => {
    try {
      const prog = await api.openWithDialog(item.path)
      if (!prog) return
      if (remember) {
        const ext = extKeyOf(item.name)
        useSettingsStore.getState().setDefaultApp(ext, prog)
        toast.success('已设为默认打开方式', `${appNameOf(prog)} · ${ext}`)
      }
      await openFileWithProgram(side, item, prog)
    } catch (err) {
      toast.error('打开失败', err instanceof Error ? err.message : String(err))
    }
  }

  /** 打开方式：系统关联应用列表 + 单次选择 + 记住默认 */
  const buildOpenWith = (side: Side, item: FileEntry): ContextMenuItem[] => {
    const ext = extKeyOf(item.name)
    const store = useSettingsStore.getState()
    const def = store.defaultApps[ext]
    const list: ContextMenuItem[] = []

    // 冷缓存时即使已记住默认应用，也把「正在查找」一并显示：默认项可立即点，列表稍后补齐
    const cold = !!ext && !hasCachedOpenWithApps(ext)
    const candidates = getCachedOpenWithApps(ext).slice(0, 7)
    if (def && !candidates.some((a) => a.path === def)) {
      candidates.unshift({ name: appNameOf(def), path: def })
    }
    for (const app of candidates) {
      const isDefault = !!def && app.path === def
      list.push({
        label: app.name,
        icon: app.iconDataUrl,
        checked: isDefault,
        hint: isDefault ? '默认' : !def && app.isSuggestedDefault ? '系统建议' : undefined,
        action: () => void openFileWithProgram(side, item, app.path)
      })
    }
    if (cold) {
      list.push({ label: '正在查找应用…', disabled: true, title: '系统应用列表加载中，请稍候' })
    } else if (!ext) {
      list.push({
        label: '该文件没有扩展名',
        disabled: true,
        title: '无法按类型匹配应用，请用「其他程序…」手动选择'
      })
    } else if (!candidates.length) {
      list.push({
        label: '没有可用的关联应用',
        disabled: true,
        title: '系统未登记该文件类型，请用「其他程序…」手动选择'
      })
    }
    if (candidates.length > 0) {
      list.push({ divider: true })
    }

    list.push({
      label: '其他程序…',
      title: '每次自行选择应用，不改变默认设置',
      action: () => void chooseAppFor(side, item, false)
    })

    list.push({
      label: '始终使用…',
      title: '选择应用并记住为该类型的默认打开方式',
      action: () => void chooseAppFor(side, item, true)
    })

    if (def) {
      list.push({ divider: true })
      list.push({
        label: `清除默认应用（${ext}）`,
        action: () => {
          store.removeDefaultApp(ext)
          toast.success('已清除默认打开方式', `${appNameOf(def)} · ${ext}`)
        }
      })
    }

    return list
  }

  function appNameOf(path: string): string {
    if (path.includes('.app')) {
      const cut = path.slice(0, path.indexOf('.app') + 4)
      return basename(cut).replace(/\.app$/i, '')
    }
    return basename(path)
  }

  // 预热「打开方式」应用列表：常见类型 + 当前目录出现的类型（后台执行，不阻塞右键）
  useEffect(() => {
    primeOpenWithApps(COMMON_OPEN_EXTS)
  }, [])

  useEffect(() => {
    const exts = [...(local?.entries || []), ...(remote?.entries || [])]
      .filter((e) => e.kind === 'file')
      .map((e) => extKeyOf(e.name))
      .filter(Boolean)
    if (!exts.length) return
    const t = window.setTimeout(() => primeOpenWithApps(exts), 250)
    return () => window.clearTimeout(t)
  }, [local?.entries, remote?.entries])

  // 应用列表异步到达时就地刷新仍打开的右键菜单，子菜单无需关闭重开
  useEffect(
    () =>
      subscribeOpenWithApps(() => {
        const last = lastMenuRef.current
        if (!last) return
        const store = useContextMenuStore.getState()
        if (!store.open || store.items !== last.items) {
          lastMenuRef.current = null
          return
        }
        const next = last.rebuild()
        last.items = next
        store.show(last.x, last.y, next)
      }),
    []
  )

  // 隐藏文件快速开关：⌘⇧. 与 Finder 一致；Windows/Linux 用 Ctrl+H
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (hidden || hasOpenDialog()) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      const mod = e.metaKey || e.ctrlKey
      const macToggle = !!e.metaKey && e.shiftKey && e.key === '.'
      const winToggle = !!e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'h'
      if (!mod || (!macToggle && !winToggle)) return
      e.preventDefault()
      e.stopPropagation()
      const cur = useSettingsStore.getState().hideDotFiles
      useSettingsStore.getState().update({ hideDotFiles: !cur })
      toast.info(cur ? '已显示隐藏文件' : '已隐藏 . 开头的项目')
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [hidden])

  // keyboard
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (hidden || hasOpenDialog()) return
      const t = e.target as HTMLElement
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      const focusedSide = (focusedPanelId?.startsWith('local')
        ? 'local'
        : focusedPanelId?.startsWith('remote')
          ? 'remote'
          : null) as Side | null
      // 焦点面板无选择时回退到有选择的面板（避免「明明选中了却提示先选中」）
      const side =
        focusedSide ??
        (local && local.selection.size ? 'local' : remote && remote.selection.size ? 'remote' : null)
      if (!side) return
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        const panel = side === 'local' ? local : remote
        if (!panel) return
        const all = visibleList(panel)
        if (e.shiftKey) {
          const paths = new Set(all.map((x) => x.path))
          const inv = new Set<string>()
          for (const p of paths) if (!panel.selection.has(p)) inv.add(p)
          setSelection(side, inv)
        } else {
          setSelection(side, new Set(all.map((x) => x.path)))
        }
      }
      if (mod && e.key.toLowerCase() === 'c') {
        e.preventDefault()
        const pref = side === 'local' ? local : remote
        const other: Side = side === 'local' ? 'remote' : 'local'
        const otherPanel = other === 'local' ? local : remote
        const target =
          pref && pref.selection.size ? side : otherPanel && otherPanel.selection.size ? other : side
        copySelection(target)
      }
      if (mod && e.key.toLowerCase() === 'i') {
        e.preventDefault()
        const panel = side === 'local' ? local : remote
        const sel = panel ? [...panel.selection] : []
        const hit = panel?.entries.find((x) => x.path === sel[0])
        if (panel && hit) openInfo(side, hit)
      }
      if (mod && e.key.toLowerCase() === 'v') {
        e.preventDefault()
        paste(side)
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        deleteItems(side, getSelectedItems(side))
      }
      // 空格 → QuickLook 预览（单个选中文件；预览浮层打开时由浮层自身捕获关闭）
      if (e.key === ' ' || e.code === 'Space') {
        const panel = side === 'local' ? local : remote
        if (!panel || quickLook) return
        const sel = [...panel.selection]
        if (sel.length !== 1) return
        const hit = panel.entries.find((x) => x.path === sel[0])
        if (!hit || hit.kind === 'dir' || panel.renaming) return
        e.preventDefault()
        setQuickLook({ side, path: hit.path })
      }
      // Enter → 打开选中项（单文件/文件夹）
      if (e.key === 'Enter') {
        const panel = side === 'local' ? local : remote
        const sel = panel ? [...panel.selection] : []
        const hit = panel?.entries.find((x) => x.path === sel[0])
        if (panel && hit && sel.length === 1) {
          e.preventDefault()
          void openItem(side, hit)
          return
        }
      }
      // Esc → 清空选择（Transmit 习惯）
      if (e.key === 'Escape') {
        const panel = side === 'local' ? local : remote
        if (!panel || !panel.selection.size) return
        e.preventDefault()
        setSelection(side, new Set(), null)
      }
      // 方向键单步移动；Shift+方向键从锚点扩展；Home/End 跳首尾
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Home' || e.key === 'End') {
        const panel = side === 'local' ? local : remote
        if (!panel) return
        const list = visibleList(panel)
        if (!list.length) return
        e.preventDefault()
        const anchor =
          panel.lastAnchor && list.some((x) => x.path === panel.lastAnchor)
            ? panel.lastAnchor
            : [...panel.selection][0]
        let next: number
        if (e.key === 'Home') next = 0
        else if (e.key === 'End') next = list.length - 1
        else {
          const cur = anchor ? list.findIndex((x) => x.path === anchor) : -1
          const step = e.key === 'ArrowDown' ? 1 : -1
          next = cur < 0 ? (step > 0 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, cur + step))
        }
        if (e.shiftKey && anchor) {
          const a = list.findIndex((x) => x.path === anchor)
          const [s, en] = a < next ? [a, next] : [next, a]
          const sel = new Set<string>()
          for (let i = s; i <= en; i++) sel.add(list[i].path)
          setSelection(side, sel, anchor)
        } else {
          setSelection(side, new Set([list[next].path]), list[next].path)
        }
        scrollEntryIntoView(side, list[next].path)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [hidden, focusedPanelId, local, remote, quickLook]) // eslint-disable-line react-hooks/exhaustive-deps

  // pointer drag: rubber-band select in-panel, transfer when released on the other panel
  useEffect(() => {
    const ROW_H = 28
    const HEADER_H = 28
    const listEl = (side: Side) =>
      document.querySelector(`.sftp-panel-col[data-side="${side}"] .sftp-files-list`) as HTMLElement | null

    const applyRubber = (side: Side, x1: number, y1: number, x2: number, y2: number) => {
      const el = listEl(side)
      const panel = side === 'local' ? local : remote
      if (!el || !panel) return
      const rect = el.getBoundingClientRect()
      const list = visibleList(panel)
      const sel = new Set<string>()
      if (useSettingsStore.getState().viewMode === 'grid') {
        const cols = gridCols(el.clientWidth || 480)
        const PAD_X = 12
        const GAP = 8
        const CELL = 96
        const PAD_Y = 8
        const colW = CELL + GAP
        const left = Math.min(x1, x2) - rect.left + el.scrollLeft - PAD_X
        const right = Math.max(x1, x2) - rect.left + el.scrollLeft - PAD_X
        const top = Math.min(y1, y2) - rect.top + el.scrollTop - HEADER_H - PAD_Y
        const bottom = Math.max(y1, y2) - rect.top + el.scrollTop - HEADER_H - PAD_Y
        const c1 = Math.max(0, Math.floor(left / colW))
        const c2 = Math.min(cols - 1, Math.floor(right / colW))
        const r1 = Math.max(0, Math.floor(top / GRID_ROW_H))
        const r2 = Math.floor(bottom / GRID_ROW_H)
        for (let r = r1; r <= r2; r++) {
          for (let c = c1; c <= c2; c++) {
            const i = r * cols + c
            if (i >= 0 && i < list.length) sel.add(list[i].path)
          }
        }
      } else {
        const ty1 = Math.min(y1, y2) - rect.top + el.scrollTop - HEADER_H
        const ty2 = Math.max(y1, y2) - rect.top + el.scrollTop - HEADER_H
        list.forEach((item, i) => {
          const top = i * ROW_H
          const bottom = top + ROW_H
          if (bottom > ty1 && top < ty2) sel.add(item.path)
        })
      }
      setSelection(side, sel)
    }

    const sideAt = (clientX: number): Side => {
      const cols = document.querySelectorAll('.sftp-panel-col')
      if (cols.length >= 2) {
        const left = cols[0].getBoundingClientRect()
        return clientX < left.right ? 'local' : 'remote'
      }
      return clientX < window.innerWidth / 2 ? 'local' : 'remote'
    }

    const makeGhost = (items: FileEntry[], fallbackName: string) => {
      const g = document.createElement('div')
      g.style.cssText = 'position:fixed;z-index:5000;pointer-events:none;padding:4px 10px;background:var(--elevated);border:1px solid var(--line-strong);border-radius:6px;font-size: var(--fs-sm);box-shadow:var(--shadow);color:var(--text);'
      const names = items.length > 1 ? `${items[0].name} 等 ${items.length} 项` : items[0]?.name || fallbackName
      g.textContent = names
      g.dataset.base = names
      document.body.appendChild(g)
      ghostRef.current = g
      document.body.style.userSelect = 'none'
      document.body.style.cursor = 'grabbing'
    }

    /** 指针下的行/网格项（含所属面板与类型），用于同侧文件夹命中 */
    const hitAt = (x: number, y: number): { side: Side; path: string; kind: string } | null => {
      const el = document.elementFromPoint(x, y) as HTMLElement | null
      const node = el?.closest('[data-path]') as HTMLElement | null
      if (!node) return null
      const panel = node.closest('.sftp-panel-col') as HTMLElement | null
      const side = panel?.getAttribute('data-side') as Side | null
      const path = node.getAttribute('data-path') || ''
      if (!side || !path) return null
      return { side, path, kind: node.getAttribute('data-kind') || '' }
    }

    const clearDropTarget = () => {
      if (!dropTargetRef.current) return
      dropTargetRef.current = null
      setDropTarget(null)
    }

    const dropTargetAt = (x: number, y: number, side: Side, items: FileEntry[]) => {
      const hit = hitAt(x, y)
      if (!hit || hit.side !== side || hit.kind !== 'dir') return null
      const plan = planMove(
        items.map((i) => ({ path: i.path, name: i.name, kind: i.kind })),
        hit.path
      )
      return plan.moves.length ? hit.path : null
    }

    const onMove = (e: MouseEvent) => {
      const m = mDownRef.current
      if (!m) return
      const dx = e.clientX - m.x
      const dy = e.clientY - m.y
      if (Math.hypot(dx, dy) <= 8) return

      // Decide mode once, at threshold crossing
      if (dragModeRef.current === 'none') {
        if (m.onRow) {
          // Started on a row → lock the transfer set NOW (before any band can clobber it)
          const panel = m.side === 'local' ? local : remote
          let sel = panel ? panel.entries.filter((x) => panel.selection.has(x.path)) : []
          if (!sel.length && m.path) {
            const hit = panel?.entries.find((x) => x.path === m.path)
            if (hit) sel = [hit]
          }
          dragItemsRef.current = sel
          dragModeRef.current = 'transfer'
          makeGhost(sel, m.path ? basename(m.path) : '')
          dropTargetRef.current = null
          setDropTarget(null)
        } else {
          // 空白区框选：详情与网格视图都支持（网格按 96+8 列距、112 行高映射）
          dragModeRef.current = 'band'
        }
      }

      if (dragModeRef.current === 'transfer') {
        if (ghostRef.current) {
          ghostRef.current.style.left = e.clientX + 12 + 'px'
          ghostRef.current.style.top = e.clientY + 12 + 'px'
          const base = ghostRef.current.dataset.base || ''
          const hit = hitAt(e.clientX, e.clientY)
          const folderHit = hit && hit.side === m.side && hit.kind === 'dir' ? hit : null
          const targetPath = folderHit
            ? dropTargetAt(e.clientX, e.clientY, m.side, dragItemsRef.current)
            : null
          // 落在文件夹上但 planMove 判定非法时，直接给出否定反馈，避免松手才发现
          const rejected = !!folderHit && !targetPath
          ghostRef.current.textContent = targetPath
            ? `${base} \u2192 ${basename(targetPath)}`
            : rejected
              ? `${base} \u2715 不能移动到「${basename(folderHit!.path)}」`
              : base
          ghostRef.current.style.borderColor = targetPath
            ? 'var(--accent)'
            : rejected
              ? 'var(--coral)'
              : 'var(--line-strong)'
          // ghost 始终保持不透明底色，避免与下方行文字叠字
          ghostRef.current.style.background = 'var(--elevated)'
          ghostRef.current.style.boxShadow = targetPath
            ? '0 0 0 3px var(--accent-soft), var(--shadow)'
            : rejected
              ? '0 0 0 3px var(--coral-soft), var(--shadow)'
              : 'var(--shadow)'
          const next = targetPath ? { side: m.side, path: targetPath } : null
          const prev = dropTargetRef.current
          if (prev?.side !== next?.side || prev?.path !== next?.path) {
            dropTargetRef.current = next
            setDropTarget(next)
          }
          document.body.style.cursor = targetPath ? 'move' : 'grabbing'
        }
        // 指针越出窗口 → 视为拖出到系统（Finder），一次手势只触发一次
        if (!dragOutRef.current && isOutsideWindow(e.clientX, e.clientY, window.innerWidth, window.innerHeight)) {
          dragOutRef.current = true
          void nativeDragOut(m.side, dragItemsRef.current)
        }
        return
      }

      if (dragModeRef.current === 'band') {
        setRubber({ side: m.side, x1: m.x, y1: m.y, x2: e.clientX, y2: e.clientY })
        applyRubber(m.side, m.x, m.y, e.clientX, e.clientY)
        document.body.style.userSelect = 'none'
        document.body.style.cursor = 'cell'
      }
    }

    const onUp = (e: MouseEvent) => {
      const m = mDownRef.current
      const mode = dragModeRef.current
      const items = dragItemsRef.current
      const draggedOut = dragOutRef.current
      dragOutRef.current = false
      mDownRef.current = null
      dragModeRef.current = 'none'
      dragItemsRef.current = []
      setRubber(null)
      dropTargetRef.current = null
      setDropTarget(null)
      if (ghostRef.current) {
        ghostRef.current.remove()
        ghostRef.current = null
      }
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
      if (!m || draggedOut) return
      if (mode === 'transfer' && items.length) {
        const target = sideAt(e.clientX)
        if (target && target !== m.side) {
          void transferItems(m.side, items)
        } else {
          const hit = hitAt(e.clientX, e.clientY)
          if (hit && hit.side === m.side) {
            if (hit.kind === 'dir') {
              const plan = planMove(
                items.map((i) => ({ path: i.path, name: i.name, kind: i.kind })),
                hit.path
              )
              if (plan.moves.length) void moveItems(m.side, items, hit.path)
              else {
                const first = plan.skipped[0]
                toast.warn('无法移动', first ? moveSkipMessage(first.reason, first.name) : '请换一个文件夹')
              }
            } else {
              toast.warn('无法移动', '拖到文件夹上才能移动')
            }
          }
        }
      }
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
    }
  }, [local, remote]) // eslint-disable-line react-hooks/exhaustive-deps

  // external file drop
  useEffect(() => {
    // 非激活页签保持挂载但不响应拖放，否则一个 drop 会被所有页签重复上传到各自服务器
    if (hidden) return
    const prevent = (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    }
    const onDrop = async (e: DragEvent) => {
      prevent(e)
      const cols = [...document.querySelectorAll('.sftp-panel-col')].filter(
        (c) => (c as HTMLElement).offsetParent !== null
      )
      let target: Side = 'local'
      if (cols.length >= 2) {
        const left = cols[0].getBoundingClientRect()
        target = e.clientX < left.right ? 'local' : 'remote'
      }
      const items = e.dataTransfer?.items
      if (!items) return
      const files: File[] = []
      for (let i = 0; i < items.length; i++) {
        const item = items[i]
        const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }).webkitGetAsEntry?.()
        if (entry) {
          await walkEntry(entry, '', files)
        } else if (item.kind === 'file') {
          const f = item.getAsFile()
          if (f) files.push(f)
        }
      }
      if (!files.length) return
      const destDir = getPath(target)
      if (!destDir) return
      const relOf = (f: File) =>
        (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name
      // 顶层条目归并：拖入一个文件夹时只问一次冲突，skip/rename 应用于整个文件夹
      const tops = new Set<string>()
      for (const f of files) {
        const top = relOf(f).split('/').filter(Boolean)[0]
        if (top) tops.add(top)
      }
      const skippedTops = new Set<string>()
      const renamedTops = new Map<string, string>()
      if (settings.transfers.confirmOverwrite) {
        const existingNames = (target === 'local' ? local : remote)?.entries.map((e) => e.name) || []
        const conflicts: string[] = []
        for (const top of tops) {
          const exists =
            target === 'local'
              ? await api.localExists(joinPath(destDir, top))
              : await api.sftpExists(server, joinPath(destDir, top))
          if (exists) conflicts.push(top)
        }
        if (conflicts.length) {
          const choice = await askOverwrite({
            title: conflicts.length === 1 ? '目标已存在' : `目标已存在 ${conflicts.length} 项`,
            message:
              conflicts.length === 1
                ? `目标位置已存在「${conflicts[0]}」，请选择处理方式。`
                : `目标位置已存在 ${conflicts.length} 项（如「${conflicts[0]}」）。此选择将应用到全部冲突项。`
          })
          if (choice === 'skip') conflicts.forEach((c) => skippedTops.add(c))
          else if (choice === 'rename') {
            const pool = [...existingNames]
            for (const c of conflicts) {
              const nn = uniqueCopyName(pool, c)
              pool.push(nn)
              renamedTops.set(c, nn)
            }
          }
        }
      }
      let ok = 0
      const madeDirs = new Set<string>()
      for (const f of files) {
        const segs = relOf(f).split('/').filter(Boolean)
        if (!segs.length) continue
        if (skippedTops.has(segs[0])) continue
        const renamed = renamedTops.get(segs[0])
        if (renamed) segs[0] = renamed
        const rel = segs.join('/')
        try {
          const buf = new Uint8Array(await f.arrayBuffer())
          const dest = joinPath(destDir, rel)
          if (target === 'local') {
            await api.localWriteFile(dest, Array.from(buf))
          } else {
            // 文件夹拖入时上传目标是多级路径，单文件上传不会自动建父目录
            const parent = parentPath(dest)
            if (parent && !madeDirs.has(parent)) {
              await api.sftpMkdir(server, parent)
              madeDirs.add(parent)
            }
            const tmp = `/tmp/shelflux-dnd-${crypto.randomUUID()}-${f.name}`
            await api.localWriteFile(tmp, Array.from(buf))
            await api.sftpUpload(
              server,
              tmp,
              dest,
              crypto.randomUUID(),
              0,
              settings.transfers.preserveTimestamps,
              Math.max(1, Math.min(10, settings.transfers.concurrency || 3)),
              true
            )
            await api.localRemove(tmp).catch(() => {})
          }
          ok++
        } catch (err) {
          toast.error('写入失败', `${rel}：${err instanceof Error ? err.message : String(err)}`)
        }
      }
      if (ok) toast.success(`已写入 ${ok} 项`)
      if (skippedTops.size) toast.info(`已跳过 ${skippedTops.size} 项已存在的目标`)
      refreshSide(target)
    }
    document.addEventListener('dragenter', prevent)
    document.addEventListener('dragover', prevent)
    document.addEventListener('drop', onDrop)
    return () => {
      document.removeEventListener('dragenter', prevent)
      document.removeEventListener('dragover', prevent)
      document.removeEventListener('drop', onDrop)
    }
  }, [hidden, local, remote, server]) // eslint-disable-line react-hooks/exhaustive-deps

  const runningCount = transfers.transfers.filter((t) => t.status === 'running').length
  const bmList = bookmarks.bookmarks[server.id] || []

  if (!ready || !local || !remote) {
    return (
      <div className="empty-state">
        <div>正在初始化 SFTP...</div>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minWidth: 0, minHeight: 0 }}>
      <div className="panel-chrome toolbar-row">
        <span className="badge sftp">SFTP</span>
        <span style={{ color: 'var(--text)', fontWeight: 550, fontSize: 'var(--fs-md)' }}>
          {server.alias || `${server.username}@${server.host}`}
        </span>
        <span style={{ color: 'var(--text-3)', fontSize: 'var(--fs-sm)', fontFamily: 'var(--font-mono)' }}>
          {server.host}
        </span>
        {runningCount > 0 && (
          <span className="badge ssh">{runningCount} 任务</span>
        )}
        <div style={{ flex: 1 }} />
        <button
          className="btn sm outline"
          disabled={!ready}
          title={ready ? '文件夹同步：本地目录与远端目录增量对比后同步' : '请先建立 SFTP 连接'}
          onClick={() => setSyncOpen(true)}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 11a8 8 0 0 0-14.9-3M4 13a8 8 0 0 0 14.9 3" />
            <path d="M4 4v4h4M20 20v-4h-4" />
          </svg>
          同步
        </button>
        <RemoteSearchToolbarButton
          active={rsOpen}
          disabled={!ready}
          onToggle={() => {
            if (rsOpen) rsClose()
            else setRsOpen(true)
          }}
        />
        <ViewModeSeg
          value={settings.viewMode}
          onChange={(m) => settings.update({ viewMode: m })}
        />
        <BookmarksButton
          server={server}
          items={bmList}
          onJump={(side, path) => {
            navigate(side, path)
          }}
          onRemove={(id) => bookmarks.remove(server.id, id)}
          onRename={(id, name) => bookmarks.rename(server.id, id, name)}
          onMove={(id, dir) => bookmarks.move(server.id, id, dir)}
        />
      </div>

      {rsOpen && (
        <RemoteSearchBar
          pattern={rsPattern}
          onPattern={setRsPattern}
          depth={rsDepth}
          onDepth={setRsDepth}
          running={rsRunning}
          root={getPath('remote') || '/'}
          onSearch={rsStart}
          onCancel={rsCancel}
          onClose={rsClose}
        />
      )}

      <div className="sftp-panels" style={{ flex: 1, display: 'flex', minWidth: 0, minHeight: 0 }}>
        <PanelCol
          side="local"
          dropTargetPath={dropTarget?.side === 'local' ? dropTarget.path : undefined}
          viewMode={settings.viewMode}
          state={local}
          setState={setLocal}
          onNavigate={(p) => navigate('local', p)}
          onRefresh={() => refreshSide('local')}
          onItemClick={(item, e) => handleItemClick('local', item, e)}
          onContext={(e, item) => panelContext('local', e, item)}
          onCommitRename={(item, name) => commitRename('local', item, name)}
          onMousedown={(e, item) => {
            if (e.button !== 0) return
            setFocusedPanel('local')
            const panel = local
            // 带修饰键的点击交给 click 做多选（⌘ 切换 / Shift 连选），mousedown 不得重置选择
            if (panel && !e.metaKey && !e.ctrlKey && !e.shiftKey && !panel.selection.has(item.path)) {
              setSelection('local', new Set([item.path]), item.path)
            }
            mDownRef.current = { x: e.clientX, y: e.clientY, side: 'local', path: item.path, onRow: true }
            dragModeRef.current = 'none'
            dragOutRef.current = false
            dragItemsRef.current = []
          }}
          onBlankMousedown={(e) => {
            if (e.button !== 0) return
            if ((e.target as HTMLElement).closest('.sftp-grid-row')) return
            if (!e.metaKey && !e.ctrlKey && !e.shiftKey) setSelection('local', new Set(), null)
            mDownRef.current = { x: e.clientX, y: e.clientY, side: 'local', path: '', onRow: false }
            dragModeRef.current = 'none'
            dragOutRef.current = false
            dragItemsRef.current = []
          }}
          onFocus={() => setFocusedPanel('local')}
          server={server}
          onNewFolder={() => onCreate('local', 'folder')}
          onTransfer={() => transferItems('local', getSelectedItems('local'))}
          onSwitchFolderTab={(id, path) => switchFolderTab('local', id, path)}
          onCloseFolderTab={(id) => closeFolderTab('local', id)}
          onAddFolderTab={() => addFolderTab('local')}
          favorites
          localBuiltins={localBuiltins}
          onBookmark={async (path) => {
            const name = await askPrompt({
              title: '收藏路径',
              message: path,
              defaultValue: basename(path) || '/'
            })
            if (!name || !name.trim()) return
            const ok = bookmarks.add(server.id, { name: name.trim(), side: 'local', path })
            if (!ok) toast.warn('该路径已收藏')
            else toast.success('已添加书签')
          }}
        />
        {rsShowing ? (
          <RemoteSearchResults
            running={rsRunning}
            hits={rsHits}
            scanned={rsScanned}
            error={rsError}
            root={getPath('remote') || '/'}
            onJump={rsJump}
            onDownload={(entry) => void transferItems('remote', [entry])}
            onClear={rsClear}
            onRetry={rsStart}
          />
        ) : (
        <PanelCol
          side="remote"
          dropTargetPath={dropTarget?.side === 'remote' ? dropTarget.path : undefined}
          viewMode={settings.viewMode}
          state={remote}
          setState={setRemote}
          onNavigate={(p) => navigate('remote', p)}
          onRefresh={() => refreshSide('remote')}
          onItemClick={(item, e) => handleItemClick('remote', item, e)}
          onContext={(e, item) => panelContext('remote', e, item)}
          onCommitRename={(item, name) => commitRename('remote', item, name)}
          onMousedown={(e, item) => {
            if (e.button !== 0) return
            setFocusedPanel('remote')
            const panel = remote
            // 带修饰键的点击交给 click 做多选（⌘ 切换 / Shift 连选），mousedown 不得重置选择
            if (panel && !e.metaKey && !e.ctrlKey && !e.shiftKey && !panel.selection.has(item.path)) {
              setSelection('remote', new Set([item.path]), item.path)
            }
            mDownRef.current = { x: e.clientX, y: e.clientY, side: 'remote', path: item.path, onRow: true }
            dragModeRef.current = 'none'
            dragOutRef.current = false
            dragItemsRef.current = []
          }}
          onBlankMousedown={(e) => {
            if (e.button !== 0) return
            if ((e.target as HTMLElement).closest('.sftp-grid-row')) return
            if (!e.metaKey && !e.ctrlKey && !e.shiftKey) setSelection('remote', new Set(), null)
            mDownRef.current = { x: e.clientX, y: e.clientY, side: 'remote', path: '', onRow: false }
            dragModeRef.current = 'none'
            dragOutRef.current = false
            dragItemsRef.current = []
          }}
          onFocus={() => setFocusedPanel('remote')}
          server={server}
          onNewFolder={() => onCreate('remote', 'folder')}
          onTransfer={() => transferItems('remote', getSelectedItems('remote'))}
          onSwitchFolderTab={(id, path) => switchFolderTab('remote', id, path)}
          onCloseFolderTab={(id) => closeFolderTab('remote', id)}
          onAddFolderTab={() => addFolderTab('remote')}
          onBookmark={async (path) => {
            const name = await askPrompt({
              title: '收藏路径',
              message: path,
              defaultValue: basename(path) || '/'
            })
            if (!name || !name.trim()) return
            const ok = bookmarks.add(server.id, { name: name.trim(), side: 'remote', path })
            if (!ok) toast.warn('该路径已收藏')
            else toast.success('已添加书签')
          }}
        />
        )}
      </div>

      {rubber && (
        <div
          className="rubber-band"
          style={{
            left: Math.min(rubber.x1, rubber.x2),
            top: Math.min(rubber.y1, rubber.y2),
            width: Math.abs(rubber.x2 - rubber.x1),
            height: Math.abs(rubber.y2 - rubber.y1)
          }}
        />
      )}
      {info && (
        <FileInfoDialog
          side={info.side}
          server={server}
          items={info.items}
          onClose={() => setInfo(null)}
          onApplied={() => refreshSide(info.side)}
        />
      )}
      {syncOpen && (
        <SyncWizard
          open
          server={server}
          initialLocalDir={getPath('local')}
          initialRemoteDir={getPath('remote')}
          onClose={() => {
            setSyncOpen(false)
            // 同步会同时改动两侧目录，统一刷新（无变更时刷新也无害）
            const l = getPath('local')
            const r = getPath('remote')
            if (l) void loadDir('local', l, { silent: true })
            if (r) void loadDir('remote', r, { silent: true })
          }}
        />
      )}
      {batchRename && (
        <BatchRenameModal
          open
          side={batchRename.side}
          allNames={batchRename.allNames}
          targets={batchRename.targets}
          onClose={() => {
            const side = batchRename.side
            const dir = getPath(side)
            setBatchRename(null)
            if (dir) void loadDir(side, dir, { silent: true })
          }}
          onApply={(fromPath, toName) => batchRenameApply(batchRename.side, fromPath, toName)}
          onDone={(okCount, skipCount) => {
            if (okCount) toast.success(`已重命名 ${okCount} 项`, skipCount ? `${skipCount} 项失败或跳过` : undefined)
            else if (skipCount) toast.error('全部失败', `${skipCount} 项未能重命名`)
          }}
        />
      )}
      {checksum && (
        <ChecksumDialog
          open
          server={server}
          target={checksum.target}
          counterpart={checksum.counterpart}
          onClose={() => setChecksum(null)}
        />
      )}
      {quickLook && (() => {
        const panel = quickLook.side === 'local' ? local : remote
        if (!panel) return null
        const entries = visibleEntries(
          panel.entries,
          panel.search,
          settings.hideDotFiles,
          panel.sortKey,
          panel.sortAsc
        )
        const cur = entries.find((e) => e.path === quickLook.path)
        if (!cur || cur.kind === 'dir') return null
        return (
          <QuickLookModal
            key={cur.path}
            side={quickLook.side}
            server={server}
            entry={cur}
            siblings={entries}
            onClose={() => setQuickLook(null)}
            onOpenDefault={(item) => void openItem(quickLook.side, item)}
          />
        )
      })()}
    </div>
  )
}

function BookmarksButton({
  server,
  items,
  onJump,
  onRemove,
  onRename,
  onMove
}: {
  server: Server
  items: { id: string; name: string; side: Side; path: string }[]
  onJump: (side: Side, path: string) => void
  onRemove: (id: string) => void
  onRename: (id: string, name: string) => void
  onMove: (id: string, dir: -1 | 1) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <div style={{ position: 'relative' }}>
      <button className="btn sm" onClick={() => setOpen((v) => !v)}>
        ☆ 书签 ({items.length})
      </button>
      {open && (
        <div
          className="bookmark-menu"
          style={{
            position: 'absolute',
            right: 0,
            top: '100%',
            marginTop: 4,
            width: 360,
            background: 'var(--elevated)',
            border: '1px solid var(--line)',
            borderRadius: 8,
            boxShadow: 'var(--shadow)',
            zIndex: 50,
            padding: 8
          }}
        >
          <div style={{ fontWeight: 600, marginBottom: 8, fontSize: 'var(--fs-sm)' }}>
            书签 · {server.alias || server.host}
          </div>
          {items.length === 0 ? (
            <div style={{ color: 'var(--text-3)', fontSize: 'var(--fs-sm)', padding: 12, textAlign: 'center' }}>
              暂无书签，使用面板上的 ☆ 收藏当前路径
            </div>
          ) : (
            items.map((b, i) => (
              <div
                key={b.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 4px',
                  cursor: 'pointer',
                  borderRadius: 4
                }}
                onClick={() => {
                  onJump(b.side, b.path)
                  setOpen(false)
                }}
              >
                <span className={`badge ${b.side}`}>{b.side === 'local' ? '本地' : '远端'}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.name}</div>
                  <div
                    style={{
                      fontSize: 'var(--fs-xs)',
                      color: 'var(--text-3)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap'
                    }}
                  >
                    {b.path}
                  </div>
                </div>
                <button
                  className="icon-btn"
                  title="上移"
                  disabled={i === 0}
                  onClick={(e) => {
                    e.stopPropagation()
                    onMove(b.id, -1)
                  }}
                >
                  ↑
                </button>
                <button
                  className="icon-btn"
                  title="下移"
                  disabled={i === items.length - 1}
                  onClick={(e) => {
                    e.stopPropagation()
                    onMove(b.id, 1)
                  }}
                >
                  ↓
                </button>
                <button
                  className="icon-btn"
                  title="重命名"
                  onClick={async (e) => {
                    e.stopPropagation()
                    const name = await askPrompt({ title: '重命名书签', defaultValue: b.name })
                    if (name) onRename(b.id, name)
                  }}
                >
                  ✎
                </button>
                <button
                  className="icon-btn"
                  title="删除"
                  onClick={(e) => {
                    e.stopPropagation()
                    onRemove(b.id)
                  }}
                >
                  ×
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}

function PanelCol({
  side,
  dropTargetPath,
  viewMode,
  state,
  setState,
  onNavigate,
  onRefresh,
  onItemClick,
  onContext,
  onCommitRename,
  onMousedown,
  onBlankMousedown,
  onFocus,
  server,
  onNewFolder,
  onSwitchFolderTab,
  onCloseFolderTab,
  onAddFolderTab,
  onBookmark,
  favorites,
  localBuiltins,
  onTransfer
}: {
  side: Side
  dropTargetPath?: string
  viewMode: ViewMode
  state: PanelState
  setState: React.Dispatch<React.SetStateAction<PanelState | null>>
  onNavigate: (path: string) => void
  onRefresh: () => void
  onItemClick: (item: FileEntry, e: React.MouseEvent) => void
  onContext: (e: React.MouseEvent, item?: FileEntry) => void
  onCommitRename: (item: FileEntry, name: string) => void
  onMousedown: (e: React.MouseEvent, item: FileEntry) => void
  onBlankMousedown: (e: React.MouseEvent) => void
  onFocus: () => void
  server: Server
  onNewFolder: () => void
  onSwitchFolderTab: (tabId: string, path: string) => void
  onCloseFolderTab: (tabId: string) => void
  onAddFolderTab: () => void
  onBookmark: (path: string) => void
  favorites?: boolean
  localBuiltins?: string[]
  onTransfer: () => void
}) {
  const active = state.tabs.find((t) => t.id === state.activeTabId)
  const path = active?.path || ''
  const hideDotFiles = useSettingsStore((s) => s.hideDotFiles)
  const list = useMemo(
    () => visibleEntries(state.entries, state.search, hideDotFiles, state.sortKey, state.sortAsc),
    [state.entries, state.search, state.sortKey, state.sortAsc, hideDotFiles]
  )

  // 网格视图：按列宽计算列数（cell 96 + gap 8 + padding 12）
  const colRef = useRef<HTMLDivElement | null>(null)
  const [colW, setColW] = useState(480)
  useEffect(() => {
    const el = colRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setColW(el.clientWidth || 480))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const cols = gridCols(colW)
  const compactColumns = colW < 500
  const denseColumns = colW < 390

  const toggleSort = (k: SortKey) => {
    setState((p) => {
      if (!p) return p
      if (p.sortKey === k) return { ...p, sortAsc: !p.sortAsc }
      return { ...p, sortKey: k, sortAsc: true }
    })
  }

  const segs = pathSegments(path)
  const focused = useAppStore.getState().focusedPanelId === side

  return (
    <div
      ref={colRef}
      className="sftp-panel-col"
      data-side={side}
      style={{
        flex: 1,
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        borderRight: side === 'local' ? '1px solid var(--line)' : undefined,
        outline: focused ? '1px solid var(--accent-soft)' : undefined
      }}
      onMouseDown={onFocus}
    >
      {favorites && side === 'local' && (
        <FavoritesBar
          currentPath={path}
          onOpen={(p) => onNavigate(p)}
          builtins={localBuiltins || []}
        />
      )}
      {/* folder tabs */}
      <div style={{ display: 'flex', alignItems: 'center', borderBottom: '1px solid var(--line)', minHeight: 30 }}>
        <span className={`badge ${side}`} style={{ margin: '0 6px' }}>
          {side === 'local' ? '本地' : '远端'}
        </span>
        {state.tabs.map((t) => {
          const label = basename(t.path) || '/'
          const act = t.id === state.activeTabId
          return (
            <div
              key={t.id}
              title={t.path}
              onClick={() => onSwitchFolderTab(t.id, t.path)}
              style={{
                padding: '4px 10px',
                cursor: 'pointer',
                background: act ? 'var(--bg)' : 'transparent',
                borderBottom: act ? '1px solid var(--accent)' : '1px solid transparent',
                display: 'flex',
                gap: 4,
                alignItems: 'center',
                fontSize: 'var(--fs-sm)',
                maxWidth: 140
              }}
            >
              <span className="tab-name-tip" data-name={t.path}>{label}</span>
              {state.tabs.length > 1 && (
                <button
                  className="btn ghost sm"
                  style={{ padding: 0, fontSize: 'var(--fs-xs)' }}
                  onClick={(e) => {
                    e.stopPropagation()
                    onCloseFolderTab(t.id)
                  }}
                >
                  ×
                </button>
              )}
            </div>
          )
        })}
        <button
          className="btn ghost sm"
          onClick={onAddFolderTab}
        >
          +
        </button>
      </div>

      {/* toolbar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '4px 6px', borderBottom: '1px solid var(--line)' }}>
        <input
          style={{ flex: 1, minWidth: 0, padding: '3px 8px', fontSize: 'var(--fs-sm)' }}
          placeholder="搜索..."
          value={state.search}
          onChange={(e) => setState((p) => (p ? { ...p, search: e.target.value } : p))}
        />
        <button className="btn sm ghost" title="上级" disabled={path === '/' || !path} onClick={() => onNavigate(parentPath(path))}>
          ↑
        </button>
        <button className="btn sm ghost" title="刷新" onClick={onRefresh}>
          ⟳
        </button>
        <button
          className="btn sm ghost"
          title={
            hideDotFiles
              ? '显示 . 开头的隐藏项目 (⌘⇧.)'
              : '隐藏 . 开头的项目 (⌘⇧.)'
          }
          aria-label={hideDotFiles ? '显示隐藏文件' : '隐藏隐藏文件'}
          aria-pressed={!hideDotFiles}
          onClick={() => useSettingsStore.getState().update({ hideDotFiles: !hideDotFiles })}
        >
          {hideDotFiles ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 3l18 18" />
              <path d="M10.6 6.2A10.8 10.8 0 0 1 12 6c5 0 9 6 9 6a17 17 0 0 1-3.1 3.7M6.5 7.7A17 17 0 0 0 3 12s4 6 9 6c1.2 0 2.4-.3 3.4-.9" />
              <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 12s4-6 9-6 9 6 9 6-4 6-9 6-9-6-9-6z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          )}
        </button>
        <button className="btn sm ghost" title="新建文件夹" onClick={onNewFolder} aria-label="新建文件夹">
          <FolderPlusSvg />
        </button>
        <button
          className="btn sm ghost"
          title={
            side === 'local'
              ? '上传选中项到远端面板'
              : '下载选中项到本地面板'
          }
          disabled={!state.selection.size}
          onClick={onTransfer}
        >
          {side === 'local' ? '上传' : '下载'}
          {state.selection.size > 1 ? ` (${state.selection.size})` : ''}
        </button>
        <button
          className="btn sm ghost"
          title="收藏当前路径"
          onClick={() => onBookmark(path)}
        >
          ☆
        </button>
      </div>

      {/* breadcrumb */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          padding: '4px 8px',
          borderBottom: '1px solid var(--line)',
          fontSize: 'var(--fs-sm)',
          overflow: 'hidden',
          gap: 2,
          minHeight: 28
        }}
        onDoubleClick={() => setState((p) => (p ? { ...p, editingPath: true } : p))}
      >
        {state.editingPath ? (
          <input
            autoFocus
            style={{ width: '100%', padding: '2px 6px' }}
            defaultValue={path}
            onFocus={(e) => e.target.select()}
            onBlur={(e) => {
              setState((p) => (p ? { ...p, editingPath: false } : p))
              const v = e.target.value.trim()
              if (v) onNavigate(v)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
              if (e.key === 'Escape') setState((p) => (p ? { ...p, editingPath: false } : p))
            }}
          />
        ) : (
          segs.map((s, i) => (
            <span key={i} style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
              {i > 0 && <span style={{ color: 'var(--text-3)', margin: '0 2px' }}>/</span>}
              <span
                style={{ cursor: 'pointer', color: 'var(--accent)', padding: '0 2px' }}
                onClick={() => onNavigate(s.path)}
              >
                {s.label}
              </span>
            </span>
          ))
        )}
        {state.selection.size > 1 && (
          <span
            style={{
              marginLeft: 'auto',
              flexShrink: 0,
              paddingLeft: 8,
              fontSize: 'var(--fs-sm)',
              color: 'var(--text-2)'
            }}
          >
            已选 {state.selection.size} 项
          </span>
        )}
      </div>

      {/* virtualized file list */}
      <FileListSection
        side={side}
        dropTargetPath={dropTargetPath}
        server={server}
        viewMode={viewMode}
        state={state}
        list={list}
        cols={cols}
        compact={compactColumns}
        dense={denseColumns}
        setState={setState}
        onContext={onContext}
        onItemClick={onItemClick}
        onMousedown={onMousedown}
        onBlankMousedown={onBlankMousedown}
        onCommitRename={onCommitRename}
        toggleSort={toggleSort}
        onRetry={onRefresh}
      />
    </div>
  )
}

function HeaderCell({
  label,
  width,
  flex,
  minWidth,
  sort,
  onClick,
  onResize
}: {
  label: string
  width?: number
  flex?: boolean
  minWidth?: number
  sort?: 'asc' | 'desc' | null
  onClick?: () => void
  onResize?: (delta: number) => void
}) {
  const startRef = useRef<{ x: number; w: number } | null>(null)
  return (
    <div
      style={{
        flex: flex ? '1 1 0' : '0 0 auto',
        width,
        minWidth: minWidth ?? 0,
        padding: '4px 8px',
        position: 'relative',
        cursor: onClick ? 'pointer' : 'default',
        overflow: 'hidden',
        whiteSpace: 'nowrap',
        textOverflow: 'ellipsis'
      }}
      onClick={onClick}
    >
      {label}
      {sort === 'asc' && ' ▲'}
      {sort === 'desc' && ' ▼'}
      {onResize && (
        <div
          className="col-resizer"
          style={{
            position: 'absolute',
            right: 0,
            top: 0,
            bottom: 0,
            width: 5,
            cursor: 'col-resize',
            zIndex: 3
          }}
          onMouseDown={(e) => {
            e.preventDefault()
            e.stopPropagation()
            startRef.current = { x: e.clientX, w: width || 0 }
            const move = (ev: MouseEvent) => {
              if (!startRef.current) return
              onResize(ev.clientX - startRef.current.x)
              startRef.current = { x: ev.clientX, w: width || 0 }
            }
            const up = () => {
              startRef.current = null
              document.body.style.cursor = ''
              document.body.style.userSelect = ''
              window.removeEventListener('mousemove', move)
              window.removeEventListener('mouseup', up)
            }
            document.body.style.cursor = 'col-resize'
            document.body.style.userSelect = 'none'
            window.addEventListener('mousemove', move)
            window.addEventListener('mouseup', up)
          }}
        />
      )}
    </div>
  )
}

function Cell({ width, children }: { width: number; children: React.ReactNode }) {
  return (
    <div
      className="sftp-grid-cell"
      style={{
        flex: '0 0 auto',
        width,
        minWidth: 0,
        padding: '4px 8px',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        color: 'var(--text-2)'
      }}
    >
      {children}
    </div>
  )
}

function RenameInput({
  defaultValue,
  onCommit,
  onCancel
}: {
  defaultValue: string
  onCommit: (v: string) => void
  onCancel: () => void
}) {
  const [v, setV] = useState(defaultValue)
  return (
    <input
      autoFocus
      maxLength={255}
      value={v}
      style={{ flex: 1, minWidth: 0, padding: '1px 4px', fontSize: 'var(--fs-sm)' }}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => onCommit(v)}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') onCommit(v)
        if (e.key === 'Escape') onCancel()
      }}
    />
  )
}

async function walkEntry(entry: FileSystemEntry, prefix: string, out: File[]): Promise<void> {
  if (entry.isFile) {
    const f = entry as FileSystemFileEntry
    await new Promise<void>((resolve) => {
      f.file((file) => {
        Object.defineProperty(file, 'webkitRelativePath', { value: prefix + file.name })
        out.push(file)
        resolve()
      }, () => resolve())
    })
  } else if (entry.isDirectory) {
    const d = entry as FileSystemDirectoryEntry
    const reader = d.createReader()
    const readBatch = (): Promise<FileSystemEntry[]> =>
      new Promise((resolve) => reader.readEntries(resolve, () => resolve([])))
    let batch = await readBatch()
    while (batch.length) {
      for (const e of batch) await walkEntry(e, prefix + entry.name + '/', out)
      batch = await readBatch()
    }
  }
}

/** 文件列表区域（加载/空态/网格/表格），供 PanelCol 与截图验证共用同一实现 */
export function FileListSection({
  side,
  dropTargetPath,
  server,
  viewMode,
  state,
  list,
  cols,
  compact,
  dense,
  setState,
  onContext,
  onItemClick,
  onMousedown,
  onBlankMousedown,
  onCommitRename,
  toggleSort,
  onRetry
}: {
  side: Side
  dropTargetPath?: string
  server: Server
  viewMode: ViewMode
  state: PanelState
  list: FileEntry[]
  cols: number
  compact: boolean
  dense: boolean
  setState: React.Dispatch<React.SetStateAction<PanelState | null>>
  onContext: (e: React.MouseEvent, item?: FileEntry) => void
  onItemClick: (item: FileEntry, e: React.MouseEvent) => void
  onMousedown: (e: React.MouseEvent, item: FileEntry) => void
  onBlankMousedown: (e: React.MouseEvent) => void
  onCommitRename: (item: FileEntry, name: string) => void
  toggleSort: (k: SortKey) => void
  onRetry: () => void
}) {
  const sizeColW = dense ? 64 : compact ? 68 : state.dragCols.size
  const modifiedColW = dense ? 104 : compact ? 116 : state.dragCols.modified
  const typeColW = compact ? 60 : state.dragCols.type
  const permissionColW = compact ? 52 : 64
  const nameMinW = compact ? 96 : 120
  const showTypeCol = viewMode !== 'list' && !dense
  const showPermissionCol = !dense
  const copyPanelDiagnostics = async () => {
    try {
      const port = server.port && server.port > 0 ? server.port : 22
      const text = await api.appDiagnostics(server.host, port, state.error || '')
      await api.copyToClipboard(text)
      toast.success('诊断信息已复制', '可粘贴给技术支持')
    } catch (err) {
      toast.error('复制诊断失败', err instanceof Error ? err.message : String(err))
    }
  }
  const emptyState = (
    <div
      style={{
        padding: '28px 16px',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 8,
        color: 'var(--text-3)',
        textAlign: 'center'
      }}
    >
      <div style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-2)' }}>此目录暂无文件</div>
      <div style={{ fontSize: 'var(--fs-sm)', maxWidth: 360, lineHeight: 1.6 }}>
        {side === 'remote'
          ? '拖入文件，或在本机面板选中后点「上传」'
          : '拖入文件，或在远端面板选中后点「下载」'}
      </div>
      <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-3)' }}>右键空白处可新建文件夹</div>
      <button className="btn sm outline" onClick={onRetry}>
        刷新目录
      </button>
    </div>
  )
  if (state.error && !state.loading && list.length === 0) {
    return (
      <div
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          padding: 20
        }}
      >
        <div style={{ width: '100%', maxWidth: 440, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 'var(--fs-md)', fontWeight: 600 }}>
            {side === 'remote' ? '远端目录读取失败' : '目录读取失败'}
          </div>
          <div
            style={{
              fontSize: 'var(--fs-sm)',
              color: 'var(--text-2)',
              textAlign: 'left',
              lineHeight: 1.6,
              whiteSpace: 'pre-wrap',
              userSelect: 'text'
            }}
          >
            {friendlyNetError(state.error)}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn sm" onClick={onRetry}>
              重试
            </button>
            {side === 'remote' && (
              <>
                <button className="btn sm" onClick={copyPanelDiagnostics}>
                  复制诊断
                </button>
                <button className="btn sm ghost" onClick={() => void api.openAppLogDir().catch(() => {})}>
                  打开日志
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    )
  }
  return (
    <>
      {state.error && list.length > 0 && !state.loading && (
        <div
          className="panel-error-banner"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '5px 10px',
            flexShrink: 0,
            background: 'var(--coral-soft)',
            color: 'var(--danger-text)',
            fontSize: 'var(--fs-sm)'
          }}
        >
          <span
            style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            title={state.error}
          >
            刷新失败：{state.error}（当前显示的是上次结果）
          </span>
          <button className="btn sm" onClick={onRetry}>
            重试
          </button>
          {side === 'remote' && (
            <button className="btn sm ghost" onClick={copyPanelDiagnostics}>
              复制诊断
            </button>
          )}
        </div>
      )}
      {/* virtualized file list */}
      {state.loading && list.length === 0 ? (
        <div style={{ flex: 1, display: 'grid', placeItems: 'center', color: 'var(--text-3)' }}>加载中...</div>
      ) : !state.loading && list.length === 0 && viewMode === 'grid' ? (
        <div
          className="sftp-files-list"
          tabIndex={-1}
          style={{ flex: 1, overflow: 'auto', minWidth: 0, minHeight: 0 }}
          onContextMenu={(e) => onContext(e)}
        >
          {emptyState}
        </div>
      ) : !state.loading && list.length === 0 ? (
        <div
          className="sftp-files-list"
          style={{ flex: 1, overflow: 'auto', minWidth: 0, minHeight: 0 }}
          onContextMenu={(e) => onContext(e)}
        >
          <div
            className="sftp-grid-row"
            style={{
              display: 'flex',
              position: 'sticky',
              top: 0,
              zIndex: 2,
              background: 'var(--elevated)',
              borderBottom: '1px solid var(--line)',
              fontSize: 'var(--fs-xs)',
              color: 'var(--text-2)',
              userSelect: 'none'
            }}
          >
            <HeaderCell label="名称" flex sort={null} />
            <HeaderCell label="大小" width={sizeColW} />
            <HeaderCell label="修改时间" width={modifiedColW} />
            {showTypeCol && <HeaderCell label="类型" width={typeColW} />}
            {showPermissionCol && <HeaderCell label="权限" width={permissionColW} />}
          </div>
          {emptyState}
        </div>
      ) : viewMode === 'grid' ? (
        <VirtualList
          items={chunkRows(list, cols)}
          rowHeight={GRID_ROW_H}
          onContextMenuBlank={(e) => {
            if ((e.target as HTMLElement).closest('[data-grid-cell]')) return
            onContext(e)
          }}
          onBlankMouseDown={onBlankMousedown}
          renderRow={(row) => (
            <div style={{ display: 'flex', gap: 8, padding: '8px 12px', height: '100%', alignItems: 'flex-start' }}>
              {row.map((item) => {
                const selected = state.selection.has(item.path)
                return (
                  <div
                    key={item.path}
                    className={dropTargetPath === item.path ? 'sftp-move-target' : undefined}
                    data-grid-cell
                    data-path={item.path}
                    data-kind={item.kind}
                    title={item.name}
                    style={{
                      width: 96,
                      height: 96,
                      flexShrink: 0,
                      borderRadius: 8,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 4,
                      cursor: 'default',
                      background: selected ? 'var(--accent-soft)' : undefined
                    }}
                    onMouseDown={(e) => {
                      e.stopPropagation()
                      onMousedown(e, item)
                    }}
                    onClick={(e) => onItemClick(item, e)}
                    onContextMenu={(e) => {
                      if (!selected) {
                        setState((p) =>
                          p ? { ...p, selection: new Set([item.path]), lastAnchor: item.path } : p
                        )
                      }
                      onContext(e, item)
                    }}
                  >
                    <Thumb
                      side={side}
                      server={server}
                      kind={item.kind}
                      name={item.name}
                      path={item.path}
                      mtime={item.modified}
                      size={item.size}
                      box={64}
                    />
                    {state.renaming === item.path ? (
                      <RenameInput
                        defaultValue={item.name}
                        onCommit={(v) => onCommitRename(item, v)}
                        onCancel={() => setState((p) => (p ? { ...p, renaming: null } : p))}
                      />
                    ) : (
                      <span
                        style={{
                          fontSize: 'var(--fs-sm)',
                          lineHeight: '14px',
                          maxHeight: 28,
                          padding: '0 2px',
                          textAlign: 'center',
                          color: 'var(--text)',
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                          wordBreak: 'break-all'
                        }}
                      >
                        {item.name}
                        {item.isSymlink ? ' →' : ''}
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        />
      ) : (
        <VirtualList
          items={list}
          rowHeight={28}
          onContextMenuBlank={(e) => {
            if ((e.target as HTMLElement).closest('.sftp-grid-row')) return
            onContext(e)
          }}
          onBlankMouseDown={onBlankMousedown}
          renderHeader={() => (
            <div
              className="sftp-grid-row"
              style={{
                display: 'flex',
                background: 'var(--elevated)',
                borderBottom: '1px solid var(--line)',
                fontSize: 'var(--fs-xs)',
                color: 'var(--text-2)',
                userSelect: 'none',
                height: 28
              }}
            >
              <HeaderCell
                label="名称"
                flex
                minWidth={nameMinW}
                sort={state.sortKey === 'name' ? (state.sortAsc ? 'asc' : 'desc') : null}
                onClick={() => toggleSort('name')}
                width={undefined}
              />
              <HeaderCell
                label="大小"
                width={sizeColW}
                sort={state.sortKey === 'size' ? (state.sortAsc ? 'asc' : 'desc') : null}
                onClick={() => toggleSort('size')}
                onResize={(delta) => {
                  setState((p) => {
                    if (!p) return p
                    const size = Math.max(56, p.dragCols.size + delta)
                    return { ...p, dragCols: { ...p.dragCols, size } }
                  })
                }}
              />
              <HeaderCell
                label="修改时间"
                width={modifiedColW}
                sort={state.sortKey === 'modified' ? (state.sortAsc ? 'asc' : 'desc') : null}
                onClick={() => toggleSort('modified')}
                onResize={(delta) => {
                  setState((p) => {
                    if (!p) return p
                    const modified = Math.max(96, p.dragCols.modified + delta)
                    const type = Math.max(80, p.dragCols.type - delta)
                    return { ...p, dragCols: { ...p.dragCols, modified, type } }
                  })
                }}
              />
              {showTypeCol && (
                <HeaderCell
                  label="类型"
                  width={typeColW}
                  sort={state.sortKey === 'type' ? (state.sortAsc ? 'asc' : 'desc') : null}
                  onClick={() => toggleSort('type')}
                  onResize={(delta) => {
                    setState((p) => {
                      if (!p) return p
                      const type = Math.max(80, p.dragCols.type + delta)
                      return { ...p, dragCols: { ...p.dragCols, type } }
                    })
                  }}
                />
              )}
              {showPermissionCol && <HeaderCell label="权限" width={permissionColW} />}
            </div>
          )}
          renderRow={(item) => {
            const selected = state.selection.has(item.path)
            return (
              <div
                className={`sftp-grid-row${dropTargetPath === item.path ? ' sftp-move-target' : ''}`}
                data-path={item.path}
                data-kind={item.kind}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  height: '100%',
                  background: selected ? 'var(--accent-soft)' : undefined,
                  cursor: 'default',
                  fontSize: 'var(--fs-sm)',
                  minWidth: 0
                }}
                onMouseDown={(e) => { e.stopPropagation(); onMousedown(e, item) } }
                onClick={(e) => onItemClick(item, e)}
                onContextMenu={(e) => {
                  if (!selected) {
                    setState((p) =>
                      p ? { ...p, selection: new Set([item.path]), lastAnchor: item.path } : p
                    )
                  }
                  onContext(e, item)
                }}
              >
                <div
                  className="sftp-grid-cell"
                  style={{
                    flex: '1 1 0',
                    minWidth: nameMinW,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '4px 8px',
                    overflow: 'hidden'
                  }}
                >
                  <FileIcon kind={item.kind} name={item.name} />
                  {state.renaming === item.path ? (
                    <RenameInput
                      defaultValue={item.name}
                      onCommit={(v) => onCommitRename(item, v)}
                      onCancel={() => setState((p) => (p ? { ...p, renaming: null } : p))}
                    />
                  ) : (
                    <span className="name-tip" data-name={item.name + (item.isSymlink ? ' →' : '')}>
                      {item.name}
                      {item.isSymlink ? ' →' : ''}
                    </span>
                  )}
                </div>
                <Cell width={sizeColW}>
                  {item.kind === 'dir' ? '—' : formatBytes(item.size)}
                </Cell>
                <Cell width={modifiedColW}>
                  <span title={formatDateTime(item.modified)}>
                    {compact ? formatDateCompact(item.modified) : formatDateTime(item.modified)}
                  </span>
                </Cell>
                {showTypeCol && (
                  <Cell width={typeColW}>{typeLabel(item.kind, item.name)}</Cell>
                )}
                {showPermissionCol && <Cell width={permissionColW}>{formatMode(item.permissions)}</Cell>}
              </div>
            )
          }}
        />
      )}
    </>
  )
}
