import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useContextMenuStore, type ContextMenuItem } from '@/stores/context-menu-store'

function isInsideMenu(el: EventTarget | null): boolean {
  return el instanceof Element && !!el.closest('.context-menu')
}

/** 当前菜单表面内可直接聚焦的项；子菜单用同一个函数单独计算 */
function enabledMenuItems(menu: Element | null): HTMLElement[] {
  if (!menu) return []
  return [...menu.querySelectorAll<HTMLElement>(':scope > [data-menu-item="true"]')].filter(
    (el) => el.getAttribute('aria-disabled') !== 'true'
  )
}

function focusMenuEdge(menu: Element | null, edge: 'first' | 'last') {
  const items = enabledMenuItems(menu)
  if (!items.length) return
  ;(edge === 'first' ? items[0] : items[items.length - 1]).focus()
}

export function ContextMenuHost() {
  const { open, x, y, items, hide } = useContextMenuStore()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const restoreRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)

  // 菜单打开后把焦点交给第一项；关闭时只在本应回到调用处的情况下恢复，
  // 避免菜单动作打开的对话框被行焦点抢走。
  useLayoutEffect(() => {
    if (open && !wasOpenRef.current) {
      const active = document.activeElement
      restoreRef.current = active instanceof HTMLElement ? active : null
      wasOpenRef.current = true
      const raf = requestAnimationFrame(() => focusMenuEdge(rootRef.current, 'first'))
      return () => cancelAnimationFrame(raf)
    }
    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false
      const target = restoreRef.current
      restoreRef.current = null
      const active = document.activeElement
      const canRestore =
        !!target?.isConnected && (!active || active === document.body || !document.documentElement.contains(active))
      if (canRestore) requestAnimationFrame(() => target.focus({ preventScroll: true }))
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent) => {
      // Only close when pressing OUTSIDE the menu tree
      if (isInsideMenu(e.target)) return
      hide()
    }
    const onScroll = (e: Event) => {
      // 菜单自身可滚动（长菜单/子菜单）；只有页面或列表滚动才需要关闭浮层
      if (isInsideMenu(e.target)) return
      hide()
    }
    document.addEventListener('mousedown', onPointerDown, true)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [open, hide])

  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const menu = active?.closest('.context-menu') as HTMLElement | null
    if (!menu) return

    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      hide()
      return
    }
    if (e.key === 'Tab') {
      // 菜单是临时浮层：Tab 退出菜单，焦点由关闭逻辑还给调用处
      e.preventDefault()
      hide()
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      const entries = enabledMenuItems(menu)
      if (!entries.length) return
      const at = active ? entries.indexOf(active) : -1
      const delta = e.key === 'ArrowDown' ? 1 : -1
      const next = at < 0 ? (delta > 0 ? 0 : entries.length - 1) : (at + delta + entries.length) % entries.length
      entries[next].focus()
      return
    }
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      e.stopPropagation()
      focusMenuEdge(menu, e.key === 'Home' ? 'first' : 'last')
      return
    }
    if (e.key === 'ArrowRight' && active?.getAttribute('aria-haspopup') === 'menu') {
      e.preventDefault()
      e.stopPropagation()
      active.click()
      requestAnimationFrame(() => focusMenuEdge(active.querySelector('.context-menu-submenu'), 'first'))
      return
    }
    if (e.key === 'ArrowLeft' && menu.classList.contains('context-menu-submenu')) {
      e.preventDefault()
      e.stopPropagation()
      ;(menu.parentElement?.closest('.context-menu-item') as HTMLElement | null)?.focus()
      return
    }
    if ((e.key === 'Enter' || e.key === ' ') && active) {
      e.preventDefault()
      e.stopPropagation()
      if (active.getAttribute('aria-haspopup') === 'menu') {
        active.click()
        requestAnimationFrame(() => focusMenuEdge(active.querySelector('.context-menu-submenu'), 'first'))
      } else {
        active.click()
      }
    }
  }

  if (!open) return null
  return (
    <div
      ref={rootRef}
      className="context-menu"
      role="menu"
      aria-label="操作菜单"
      tabIndex={-1}
      style={{ left: x, top: y }}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={onMenuKeyDown}
    >
      {items.map((item, i) => (
        <MenuRow key={i} item={item} onDone={hide} reserveIcon={items.some(includesIcon)} />
      ))}
    </div>
  )
}

function includesIcon(item: ContextMenuItem): boolean {
  return !!item.icon || !!item.submenu?.some((s) => !!s.icon)
}

function MenuRow({
  item,
  onDone,
  reserveIcon
}: {
  item: ContextMenuItem
  onDone: () => void
  reserveIcon?: boolean
}) {
  const [subOpen, setSubOpen] = useState(false)
  const [subShift, setSubShift] = useState(0)
  const [subFlip, setSubFlip] = useState(false)
  const subRef = useRef<HTMLDivElement | null>(null)
  const closeTimer = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (closeTimer.current) window.clearTimeout(closeTimer.current)
    }
  }, [])

  // 子菜单贴边修正：下方放不下就上移，右侧放不下就翻到左侧
  useLayoutEffect(() => {
    if (!subOpen) {
      setSubShift(0)
      setSubFlip(false)
      return
    }
    const el = subRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const margin = 8
    let shift = 0
    if (rect.bottom > window.innerHeight - margin) shift = window.innerHeight - margin - rect.bottom
    if (rect.top + shift < margin) shift = margin - rect.top
    setSubShift(Math.round(shift))
    setSubFlip(rect.right > window.innerWidth - margin)
  }, [subOpen])

  if (item.divider) return <div className="context-menu-divider" role="separator" />

  // 自定义内容行（如颜色标记圆点排）：交互由内容自行处理
  if (item.content) {
    return <div className="context-menu-item context-menu-custom">{item.content}</div>
  }

  const scheduleCloseSub = () => {
    if (closeTimer.current) window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(() => setSubOpen(false), 200)
  }

  const cancelCloseSub = () => {
    if (closeTimer.current) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }

  const runAction = (e: React.MouseEvent | React.MouseEvent) => {
    if (item.disabled) return
    e.stopPropagation()
    e.preventDefault()
    const fn = item.action || item.onClick
    if (!fn) return
    // Fire action first, then close — so async dialogs still launch
    fn()
    onDone()
  }

  const onClick = (e: React.MouseEvent) => {
    if (item.disabled) return
    if (item.submenu?.length) {
      e.stopPropagation()
      setSubOpen(true)
      return
    }
    runAction(e)
  }

  // Also fire on mousedown so a global closer can't steal the click
  const onMouseDown = (e: React.MouseEvent) => {
    if (item.disabled || item.submenu?.length) {
      e.stopPropagation()
      return
    }
    e.stopPropagation()
  }

  return (
    <div
      className={`context-menu-item ${item.danger ? 'danger' : ''} ${item.disabled ? 'disabled' : ''}`}
      title={item.title}
      role="menuitem"
      tabIndex={-1}
      data-menu-item="true"
      aria-disabled={item.disabled || undefined}
      aria-haspopup={item.submenu?.length ? 'menu' : undefined}
      aria-expanded={item.submenu?.length ? subOpen : undefined}
      onClick={onClick}
      onMouseDown={onMouseDown}
      onMouseEnter={() => {
        cancelCloseSub()
        if (item.submenu?.length) setSubOpen(true)
      }}
      onMouseLeave={() => {
        if (item.submenu?.length) scheduleCloseSub()
      }}
    >
      {reserveIcon ? (
        item.icon ? (
          <img className="context-menu-icon" src={item.icon} alt="" draggable={false} />
        ) : (
          <span className="context-menu-icon" aria-hidden />
        )
      ) : null}
      <span className="context-menu-label">{item.label}</span>
      {item.hint ? <span className="context-menu-hint">{item.hint}</span> : null}
      {item.checked ? <span className="context-menu-check">✓</span> : null}
      {item.submenu?.length ? (
        <>
          <span style={{ opacity: 0.5 }}>›</span>
          {subOpen && (
            <div
              ref={subRef}
              className="context-menu context-menu-submenu"
              role="menu"
              aria-label="更多操作"
              style={{
                transform: subShift ? `translateY(${subShift}px)` : undefined,
                ...(subFlip ? { left: 'auto', right: '100%' } : null)
              }}
              onMouseEnter={cancelCloseSub}
              onMouseLeave={scheduleCloseSub}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
            >
              {item.submenu.map((s, i) => (
                <MenuRow key={i} item={s} onDone={onDone} reserveIcon={item.submenu!.some(includesIcon)} />
              ))}
            </div>
          )}
        </>
      ) : null}
    </div>
  )
}
