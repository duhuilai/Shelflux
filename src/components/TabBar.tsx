import { Fragment, useState } from 'react'
import { useTabStore, openLocalTerminal } from '@/stores/tab-store'
import { useAppStore, useForwardStore } from '@/stores/ui-store'
import { showContextMenu, useContextMenuStore, type ContextMenuItem } from '@/stores/context-menu-store'
import { askPrompt } from '@/stores/dialog-store'
import type { Tab } from '@/types'
import './TabBar.css'

/** 颜色标记取既有令牌（design-v1.1-ui §2.6） */
const TAB_COLORS: { key: string; name: string }[] = [
  { key: 'accent', name: '蓝' },
  { key: 'mint', name: '薄荷' },
  { key: 'amber', name: '琥珀' },
  { key: 'coral', name: '珊瑚' },
  { key: 'violet', name: '紫' },
  { key: 'cyan', name: '青' }
]

function displayTitle(t: Tab): string {
  return t.customTitle || t.title
}

function KindIcon({ kind }: { kind: Tab['kind'] }) {
  if (kind === 'sftp') {
    return (
      /* logo path lines */
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
        <path d="M4 7c4 0 4 4 9 4" />
        <path d="M4 12h16" />
        <path d="M4 17c4 0 4-4 9-4" />
      </svg>
    )
  }
  if (kind === 'local') {
    return (
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
        <rect x="4" y="5" width="16" height="14" rx="2" />
        <path d="M8 10l2.5 2.5L8 15M12 15h4" />
      </svg>
    )
  }
  return (
    /* logo chevron + tail */
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 6l6 6-6 6" />
      <path d="M14 16h5" />
    </svg>
  )
}

export function TabBar() {
  const { tabs, activeId, setActive, closeTab, renameTab, setPinned, setTabColor, reorderTab, closeOthers, closeToRight } =
    useTabStore()
  const setServerPickerOpen = useAppStore((s) => s.setServerPickerOpen)
  const runtimes = useForwardStore((s) => s.runtimes)
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropHint, setDropHint] = useState<{ id: string; before: boolean } | null>(null)

  const openTabMenu = (e: React.MouseEvent, t: Tab) => {
    const idx = tabs.findIndex((x) => x.id === t.id)
    const others = tabs.filter((x) => x.id !== t.id && !x.pinned)
    const right = tabs.slice(idx + 1).filter((x) => !x.pinned)
    const hideMenu = () => useContextMenuStore.getState().hide()

    const colorRow = (
      <div className="tab-color-row">
        {TAB_COLORS.map((c) => (
          <button
            key={c.key}
            className={`tab-color-dot ${t.color === c.key ? 'current' : ''}`}
            style={{ background: `var(--${c.key})` }}
            title={c.name}
            aria-label={`标记为${c.name}`}
            onClick={(e) => {
              e.stopPropagation()
              setTabColor(t.id, c.key)
              hideMenu()
            }}
          >
            {t.color === c.key && (
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--text-inverse)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 13l4 4L19 7" />
              </svg>
            )}
          </button>
        ))}
        <button
          className="tab-color-none"
          onClick={(e) => {
            e.stopPropagation()
            setTabColor(t.id, undefined)
            hideMenu()
          }}
        >
          <span className="tab-color-none-circle" />
          无颜色
        </button>
      </div>
    )

    const items: ContextMenuItem[] = [
      {
        label: '重命名',
        action: async () => {
          const name = await askPrompt({
            title: '重命名页签',
            defaultValue: displayTitle(t),
            confirmText: '确定'
          })
          if (name !== null) renameTab(t.id, name)
        }
      },
      {
        label: t.pinned ? '取消固定' : '固定页签',
        action: () => setPinned(t.id, !t.pinned)
      },
      {
        label: '颜色标记',
        submenu: [{ content: colorRow }]
      },
      { divider: true },
      { label: '关闭', action: () => closeTab(t.id) },
      {
        label: '关闭其他',
        disabled: others.length === 0,
        action: () => closeOthers(t.id)
      },
      {
        label: '关闭右侧全部',
        disabled: right.length === 0,
        action: () => closeToRight(t.id)
      }
    ]
    showContextMenu(e, items)
  }

  const onDragOverTab = (e: React.DragEvent, t: Tab) => {
    if (!dragId || dragId === t.id) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const rect = e.currentTarget.getBoundingClientRect()
    const before = e.clientX < rect.left + rect.width / 2
    setDropHint((h) => (h?.id === t.id && h.before === before ? h : { id: t.id, before }))
  }

  const onDropTab = (e: React.DragEvent, t: Tab) => {
    e.preventDefault()
    setDropHint(null)
    setDragId(null)
    if (!dragId || dragId === t.id) return
    const from = tabs.findIndex((x) => x.id === dragId)
    const target = tabs.findIndex((x) => x.id === t.id)
    if (from < 0 || target < 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    const before = e.clientX < rect.left + rect.width / 2
    let to = target + (before ? 0 : 1)
    if (from < to) to -= 1
    // 固定区/自由区边界由 moveTab 内部钳制
    reorderTab(dragId, to)
  }

  return (
    <div className="tabbar">
      <div className="tabbar-list">
        {tabs.map((t, i) => {
          const isActive = activeId === t.id
          let tunnelRunning = 0
          let tunnelError = false
          for (const tu of t.server.tunnels || []) {
            const rt = runtimes[tu.id]
            if (rt?.state === 'running') tunnelRunning++
            else if (rt?.state === 'error') tunnelError = true
          }
          const isLastPinned = t.pinned && i + 1 < tabs.length && !tabs[i + 1].pinned
          const hint = dropHint?.id === t.id ? dropHint : null
          return (
            <Fragment key={t.id}>
              <div
                className={`tab ${isActive ? 'active' : ''} ${t.pinned ? 'pinned' : ''} ${
                  dragId === t.id ? 'dragging' : ''
                }`}
                onClick={() => setActive(t.id)}
                onContextMenu={(e) => openTabMenu(e, t)}
                title={displayTitle(t)}
                draggable
                onDragStart={(e) => {
                  setDragId(t.id)
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData('text/plain', t.id)
                }}
                onDragOver={(e) => onDragOverTab(e, t)}
                onDrop={(e) => onDropTab(e, t)}
                onDragEnd={() => {
                  setDragId(null)
                  setDropHint(null)
                }}
              >
                {t.color && <span className="tab-color-bar" style={{ background: `var(--${t.color})` }} />}
                {hint && <span className={`tab-drop-indicator ${hint.before ? 'before' : 'after'}`} />}
                <span className={`tab-icon ${t.kind}`}>
                  <KindIcon kind={t.kind} />
                </span>
                {t.pinned ? (
                  <span className="tab-pin-icon" aria-label="已固定">
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 17v5" />
                      <path d="M9 3h6l-1 7 3 3H7l3-3-1-7z" />
                    </svg>
                  </span>
                ) : (
                  <>
                    <span className="tab-title">{displayTitle(t)}</span>
                    {(tunnelRunning > 0 || tunnelError) && (
                      <span
                        className={`tab-tunnel-badge ${tunnelError ? 'error' : ''}`}
                        title={tunnelError ? '有隧道启动失败（打开隧道面板查看）' : `${tunnelRunning} 条 SSH 隧道运行中`}
                      >
                        ⇄{tunnelRunning > 0 ? `×${tunnelRunning}` : '!'}
                      </span>
                    )}
                    <span className={`tab-kind-dot ${t.kind}`} />
                    <button
                      className="tab-close"
                      onClick={(e) => {
                        e.stopPropagation()
                        closeTab(t.id)
                      }}
                      aria-label="关闭页签"
                    >
                      ×
                    </button>
                  </>
                )}
              </div>
              {isLastPinned && <div className="tab-zone-divider" aria-hidden="true" />}
            </Fragment>
          )
        })}
      </div>
      <button
        className="tab-new"
        title="本地终端"
        aria-label="打开本地终端"
        onClick={() => openLocalTerminal()}
        style={{ marginRight: 2 }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M7 10l2.5 2.5L7 15M12 15h4" strokeLinecap="round" />
        </svg>
      </button>
      <button
        className="tab-new"
        title="新建连接 (Ctrl/Cmd + N)"
        aria-label="新建连接"
        onClick={() => setServerPickerOpen(true)}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
          <path d="M12 5v14M5 12h14" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  )
}