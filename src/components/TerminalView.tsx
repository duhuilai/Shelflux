import { useCallback, useEffect, useRef, useState } from 'react'
import { useTabStore } from '@/stores/tab-store'
import { askConfirm, hasOpenDialog } from '@/stores/dialog-store'
import {
  paneHotkeyAction,
  paneHotkeyBlocked,
  visibleOverlayOpen
} from '@/lib/hotkey-guards'
import { requestClosePaneOrTab } from '@/lib/pane-close'
import { useTerminalSessionStore } from '@/stores/terminal-session-store'
import { showContextMenu } from '@/stores/context-menu-store'
import { RECONNECT_MAX_ATTEMPTS } from '@/lib/reconnect'
import { PaneTerminal, type PaneActions, type PaneSnapshot } from './PaneTerminal'
import {
  canSplit,
  findLeaf,
  leavesOf,
  makeLeaf,
  paneCount,
  ratioFromPointer,
  rectsOf
} from '@/lib/pane-tree'
import { shouldShowReconnect, statusLabel } from '@/lib/terminal-status'
import type { PaneNode, PaneSplit, Tab } from '@/types'
import './TerminalView.css'

/** 三主题线性的警告图标（svg，非 emoji），广播横幅用 */
function WarnIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3l9 16H3l9-16z" />
      <path d="M12 10v4" />
      <path d="M12 17v.5" />
    </svg>
  )
}

/** 广播 toggle 的图标：一点向多点分发（线性 svg） */
function BroadcastIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <circle cx="5" cy="12" r="2" fill="currentColor" stroke="none" />
      <circle cx="19" cy="6" r="2" />
      <circle cx="19" cy="12" r="2" />
      <circle cx="19" cy="18" r="2" />
      <path d="M7 11l10-4M7 12h10M7 13l10 4" />
    </svg>
  )
}

/** 外观图标（调色板/光标） */
function AppearanceIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <circle cx="8" cy="10" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="7.5" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="16" cy="10" r="1.4" fill="currentColor" stroke="none" />
      <path d="M12 21a3 3 0 0 0 0-6c-1.5 0-2.5-1-2.5-2" />
    </svg>
  )
}

/** 分屏图标（16px 线性：一格裂为两格） */
function SplitIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M12 4v16" />
    </svg>
  )
}

/** 会话日志圆点图标 */
function LogIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** pane 未上报快照前的占位状态（新 pane 连接中，§2.3 loading） */
const PLACEHOLDER_SNAPSHOT: PaneSnapshot = {
  status: 'connecting',
  error: null,
  autoAttempt: null,
  logState: 'off',
  logFile: null,
  logError: null,
  searchOpen: false,
  hostLabel: ''
}

/** 分割线：可见 1px --line-strong、命中区 4px、拖拽实时改比例（§2.3） */
function PaneDivider({
  vertical,
  splitId,
  tabId
}: {
  vertical: boolean
  splitId: string
  tabId: string
}) {
  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault()
      const wrap = (e.currentTarget as HTMLElement).parentElement?.getBoundingClientRect()
      if (!wrap || (vertical ? wrap.width <= 0 : wrap.height <= 0)) return
      const move = (ev: PointerEvent) => {
        const ratio = ratioFromPointer(
          vertical ? 'vertical' : 'horizontal',
          vertical ? ev.clientX : ev.clientY,
          vertical ? wrap.left : wrap.top,
          vertical ? wrap.width : wrap.height
        )
        useTabStore.getState().setPaneRatio(tabId, splitId, ratio)
      }
      const up = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        document.body.style.cursor = ''
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
      document.body.style.cursor = vertical ? 'col-resize' : 'row-resize'
    },
    [vertical, splitId, tabId]
  )
  return (
    <div
      className={`pane-divider ${vertical ? 'v' : 'h'}`}
      role="separator"
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      onPointerDown={onPointerDown}
    />
  )
}

/**
 * 终端页签容器（批次 5 · §2.3）：页签级工具栏 + 广播横幅 + pane 树。
 * 会话逻辑全部在 PaneTerminal（每 pane 独立连接/重连/搜索/日志/广播注册），
 * 工具栏反映「聚焦 pane」的状态，动作经 actions 注册表转交给聚焦 pane。
 */
export function TerminalView({ tab, hidden }: { tab: Tab; hidden: boolean }) {
  const panes = useTabStore((s) => s.tabs.find((t) => t.id === tab.id)?.panes)
  const storeFocusedPaneId = useTabStore((s) => s.tabs.find((t) => t.id === tab.id)?.focusedPaneId)

  // 旧页签兜底：无 pane 树时用稳定 id 建单叶子根（挂载后立即 ensurePanes）
  const legacyPaneId = useRef(crypto.randomUUID())
  const root: PaneNode = panes ?? makeLeaf(tab.focusedPaneId ?? legacyPaneId.current)
  useEffect(() => {
    const t = useTabStore.getState().tabs.find((x) => x.id === tab.id)
    if (t && !t.panes) useTabStore.getState().ensurePanes(tab.id, makeLeaf(legacyPaneId.current))
  }, [tab.id])

  const leaves = leavesOf(root)
  const focusId =
    storeFocusedPaneId && findLeaf(root, storeFocusedPaneId)
      ? storeFocusedPaneId
      : leaves[0]?.id ?? ''

  // ---------- pane 状态快照 / 动作注册表 ----------
  const [snapshots, setSnapshots] = useState<Record<string, PaneSnapshot>>({})
  const actionsRef = useRef(new Map<string, PaneActions>())

  const takeSnapshot = useCallback((paneId: string, snap: PaneSnapshot) => {
    setSnapshots((prev) => {
      const cur = prev[paneId]
      if (
        cur &&
        cur.status === snap.status &&
        cur.error === snap.error &&
        cur.autoAttempt === snap.autoAttempt &&
        cur.logState === snap.logState &&
        cur.logFile === snap.logFile &&
        cur.logError === snap.logError &&
        cur.searchOpen === snap.searchOpen &&
        cur.hostLabel === snap.hostLabel
      ) {
        return prev
      }
      return { ...prev, [paneId]: snap }
    })
  }, [])

  const bindActions = useCallback((paneId: string, actions: PaneActions | null) => {
    if (actions) actionsRef.current.set(paneId, actions)
    else actionsRef.current.delete(paneId)
  }, [])

  // pane 关闭后回收快照（会话/日志/注册表由 PaneTerminal 卸载时自行释放）
  const leafIdsKey = leaves.map((l) => l.id).join(',')
  useEffect(() => {
    const ids = new Set(leafIdsKey ? leafIdsKey.split(',') : [])
    setSnapshots((prev) => {
      let changed = false
      const next: Record<string, PaneSnapshot> = {}
      for (const k of Object.keys(prev)) {
        if (ids.has(k)) next[k] = prev[k]
        else changed = true
      }
      return changed ? next : prev
    })
  }, [leafIdsKey])

  // ---------- ⌘K 发送目标同步（tabId → 聚焦 pane） ----------
  useEffect(() => {
    if (focusId) useTerminalSessionStore.getState().setTabPane(tab.id, focusId)
  }, [tab.id, focusId])
  useEffect(
    () => () => {
      useTerminalSessionStore.getState().clearTabPane(tab.id)
    },
    [tab.id]
  )

  // ---------- 广播输入（§2.5） ----------
  const broadcast = useTerminalSessionStore((s) => s.broadcast)
  const sessionCount = useTerminalSessionStore((s) => Object.keys(s.handles).length)
  const setBroadcast = useTerminalSessionStore((s) => s.setBroadcast)
  const [bannerState, setBannerState] = useState<'hidden' | 'shown' | 'closing'>('hidden')

  useEffect(() => {
    if (broadcast) {
      setBannerState('shown')
      return
    }
    if (bannerState === 'shown') {
      setBannerState('closing')
      const t = setTimeout(() => setBannerState('hidden'), 160)
      return () => clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [broadcast])

  const onBroadcastToggle = useCallback(async () => {
    if (broadcast) {
      setBroadcast(false)
      return
    }
    const n = Object.keys(useTerminalSessionStore.getState().handles).length
    if (n < 2) return
    const ok = await askConfirm({
      title: '开启广播输入',
      message: `广播输入会把你的按键同时发送到全部 ${n} 个打开的终端。确定开启？`,
      confirmText: '开启'
    })
    if (ok) setBroadcast(true)
  }, [broadcast, setBroadcast])

  // ---------- 分屏（§2.3） ----------
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const bodySizeRef = useRef({ w: 0, h: 0 })
  const [, forceSize] = useState(0)
  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const measure = () => {
      const next = { w: el.clientWidth, h: el.clientHeight }
      if (next.w !== bodySizeRef.current.w || next.h !== bodySizeRef.current.h) {
        bodySizeRef.current = next
        forceSize((v) => v + 1) // 窗口尺寸影响 canSplit 守卫结果
      }
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const splitGeometry = useCallback(() => {
    const { w, h } = bodySizeRef.current
    const rects = rectsOf(root, w, h)
    const r = rects[focusId]
    return { winW: window.innerWidth, paneW: r?.w ?? w, paneH: r?.h ?? h }
  }, [root, focusId])

  const split = useCallback(
    (direction: PaneSplit['direction']) => {
      if (!focusId || !canSplit(splitGeometry(), direction)) return
      useTabStore.getState().splitPane(tab.id, focusId, direction)
    },
    [focusId, splitGeometry, tab.id]
  )

  const closePaneRequested = useCallback(
    (paneId: string) => {
      // 统一入口（#87）：最后 pane → 确认后 closeTab；多 pane 只 closePane
      void requestClosePaneOrTab(tab.id, paneId)
    },
    [tab.id]
  )

  const focusPaneHere = useCallback(
    (paneId: string) => {
      useTabStore.getState().focusPane(tab.id, paneId)
    },
    [tab.id]
  )

  const openSplitMenu = useCallback(
    (e: React.MouseEvent) => {
      const geom = splitGeometry()
      const tooSmall = { disabled: true, title: '窗口太小，无法继续分割' }
      showContextMenu(e, [
        {
          label: '垂直分割（左右） ⌘D',
          ...(canSplit(geom, 'vertical') ? {} : tooSmall),
          action: () => split('vertical')
        },
        {
          label: '水平分割（上下） ⌘⇧D',
          ...(canSplit(geom, 'horizontal') ? {} : tooSmall),
          action: () => split('horizontal')
        },
        { divider: true },
        {
          label: paneCount(root) > 1 ? '关闭当前面板' : '关闭当前面板（最后一个将关闭页签）',
          action: () => closePaneRequested(focusId)
        }
      ])
    },
    [splitGeometry, split, root, focusId, closePaneRequested]
  )

  // ---------- 快捷键（捕获期；仅 Cmd 组合，弹窗/输入框守卫见 hotkey-guards §#53/#54） ----------
  useEffect(() => {
    if (hidden) return
    const onKey = (e: KeyboardEvent) => {
      const action = paneHotkeyAction(e)
      if (!action) return
      if (
        paneHotkeyBlocked(e.target, {
          dialogOpen: hasOpenDialog(),
          overlayOpen: visibleOverlayOpen()
        })
      )
        return
      e.preventDefault()
      e.stopPropagation()
      switch (action) {
        case 'split-vertical':
          split('vertical')
          break
        case 'split-horizontal':
          split('horizontal')
          break
        case 'close-pane':
          void closePaneRequested(focusId)
          break
        case 'focus-prev':
          useTabStore.getState().cyclePaneFocus(tab.id, -1)
          break
        case 'focus-next':
          useTabStore.getState().cyclePaneFocus(tab.id, 1)
          break
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [hidden, split, closePaneRequested, focusId, tab.id])

  // ---------- 工具栏（反映聚焦 pane） ----------
  const snap = snapshots[focusId] ?? PLACEHOLDER_SNAPSHOT
  const hostLabel =
    snap.hostLabel ||
    (tab.kind === 'local' ? '本地终端' : `${tab.server.username}@${tab.server.host}`)
  const actions = actionsRef.current.get(focusId)
  const statusText =
    snap.autoAttempt !== null
      ? `重连中 (${snap.autoAttempt}/${RECONNECT_MAX_ATTEMPTS})`
      : statusLabel(snap.status)
  const dotClass =
    snap.status === 'connected'
      ? 'connected'
      : snap.status === 'error'
        ? 'error'
        : snap.status === 'connecting' || snap.autoAttempt !== null
          ? 'connecting'
          : ''

  const renderNode = (node: PaneNode): React.ReactNode => {
    if (node.kind === 'leaf') {
      return (
        <PaneTerminal
          key={node.id}
          tab={tab}
          pane={node}
          hidden={hidden}
          focused={node.id === focusId}
          onFocus={focusPaneHere}
          onClosePane={closePaneRequested}
          onSnapshot={takeSnapshot}
          onActions={bindActions}
        />
      )
    }
    const vertical = node.direction === 'vertical'
    return (
      <div key={node.id} className={`pane-split ${vertical ? 'v' : 'h'}`}>
        <div className="pane-cell" style={{ flex: `0 0 calc(${node.ratio * 100}% - 2px)` }}>
          {renderNode(node.children[0])}
        </div>
        <PaneDivider vertical={vertical} splitId={node.id} tabId={tab.id} />
        <div className="pane-cell" style={{ flex: '1 1 0' }}>
          {renderNode(node.children[1])}
        </div>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minWidth: 0, minHeight: 0 }}>
      <div className="panel-chrome toolbar-row" style={{ gap: 10 }}>
        <span className={`status-dot ${dotClass}`} />
        <span style={{ color: 'var(--text-2)', fontSize: 'var(--fs-md)', fontWeight: 500 }}>{statusText}</span>
        <span
          style={{
            color: 'var(--text-3)',
            fontSize: 'var(--fs-sm)',
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap'
          }}
          title={hostLabel}
        >
          {hostLabel}
        </span>
        <div style={{ flex: 1 }} />
        {snap.autoAttempt !== null && (
          <button className="btn sm outline" onClick={() => actions?.stopReconnect()} title="停止自动重连">
            停止重连
          </button>
        )}
        {shouldShowReconnect(snap.status) && snap.autoAttempt === null && (
          <button className="btn sm primary" onClick={() => actions?.reconnect()} title="重新连接 (Ctrl/Cmd + R)">
            重新连接
          </button>
        )}
        {snap.logState === 'off' ? (
          <button
            className="icon-btn"
            disabled={snap.status !== 'connected' || !actions}
            title={snap.status !== 'connected' ? '连接后才能记录会话日志' : '记录会话日志'}
            aria-label="记录会话日志"
            onClick={() => actions?.startLog()}
          >
            <LogIcon />
          </button>
        ) : (
          <button
            className={`term-log-btn ${snap.logState === 'error' ? 'error' : ''}`}
            title={
              snap.logState === 'on'
                ? `正在记录到 ${snap.logFile || ''}`
                : `日志写入失败：${snap.logError || '未知错误'}`
            }
            onClick={(e) => actions?.openLogMenu(e)}
          >
            <span className="term-log-dot" />
            <span className="term-log-label">{snap.logState === 'on' ? '记录中' : '日志错误'}</span>
          </button>
        )}
        <button
          className={`icon-btn broadcast-toggle ${broadcast ? 'on' : ''}`}
          aria-pressed={broadcast}
          disabled={sessionCount < 2}
          title={
            sessionCount < 2
              ? '至少打开两个终端才能广播'
              : broadcast
                ? '关闭广播输入'
                : '广播输入：按键同步到所有终端'
          }
          aria-label="广播输入"
          onClick={() => void onBroadcastToggle()}
        >
          <BroadcastIcon />
        </button>
        <button
          className="icon-btn"
          title="分屏（垂直 ⌘D / 水平 ⌘⇧D）"
          aria-label="分屏"
          onClick={openSplitMenu}
        >
          <SplitIcon />
        </button>
        <button
          className="icon-btn"
          title="本会话外观（光标样式 / 配色覆盖）"
          aria-label="本会话外观"
          onClick={(e) => actions?.openAppearanceMenu(e)}
          disabled={!actions}
        >
          <AppearanceIcon />
        </button>
        <button
          className={`btn sm ${snap.searchOpen ? 'primary' : 'ghost'}`}
          onClick={() => actions?.toggleSearch()}
          disabled={!actions}
        >
          搜索
        </button>
      </div>

      {bannerState !== 'hidden' && (
        <div className={`broadcast-banner ${bannerState === 'closing' ? 'closing' : ''}`} role="status">
          <span className="broadcast-banner-icon">
            <WarnIcon />
          </span>
          <span className="broadcast-banner-text">
            广播输入已开启 · 按键将同步发送到 <span className="broadcast-count">{sessionCount}</span> 个会话
          </span>
          <div style={{ flex: 1 }} />
          <button className="btn sm outline" onClick={() => setBroadcast(false)}>
            关闭广播
          </button>
        </div>
      )}

      <div
        ref={bodyRef}
        className="term-panes"
        style={{
          flex: 1,
          position: 'relative',
          minWidth: 0,
          minHeight: 0,
          background: 'var(--bg-deep)'
        }}
      >
        {renderNode(root)}
      </div>
    </div>
  )
}
