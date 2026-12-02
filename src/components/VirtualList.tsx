import { useCallback, useEffect, useRef, useState } from 'react'

const OVERSCAN = 16

/**
 * Windowed list for large directories.
 * Renders only visible rows + overscan; total height is spacer-based.
 */
export function VirtualList<T>({
  items,
  rowHeight = 28,
  renderRow,
  renderHeader,
  headerHeight = 28,
  onContextMenuBlank,
  onBlankMouseDown
}: {
  items: T[]
  rowHeight?: number
  renderRow: (item: T, index: number) => React.ReactNode
  renderHeader?: () => React.ReactNode
  headerHeight?: number
  onContextMenuBlank?: (e: React.MouseEvent) => void
  onBlankMouseDown?: (e: React.MouseEvent) => void
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH, setViewH] = useState(480)

  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    setScrollTop(el.scrollTop)
  }, [])

  const measure = useCallback((el: HTMLDivElement | null) => {
    scrollRef.current = el
    if (el) setViewH(el.clientHeight || 480)
  }, [])

  // Keep viewport height in sync with layout changes
  useEffect(() => {
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      setViewH(el.clientHeight || 480)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN)
  const visibleCount = Math.ceil(viewH / rowHeight) + OVERSCAN * 2
  const end = Math.min(items.length, start + visibleCount)
  const slice = items.slice(start, end)
  const padTop = start * rowHeight
  const padBottom = Math.max(0, (items.length - end) * rowHeight)

  return (
    <div
      ref={measure}
      className="sftp-files-list"
      tabIndex={-1}
      style={{
        flex: 1,
        overflow: 'auto',
        minWidth: 0,
        minHeight: 0,
        position: 'relative'
      }}
      onScroll={onScroll}
      onContextMenu={onContextMenuBlank}
      onMouseDown={onBlankMouseDown}
    >
      {renderHeader && (
        <div style={{ position: 'sticky', top: 0, zIndex: 2, height: headerHeight }}>
          {renderHeader()}
        </div>
      )}
      {padTop > 0 && <div style={{ height: padTop }} />}
      {slice.map((item, i) => (
        <div key={start + i} style={{ height: rowHeight }}>
          {renderRow(item, start + i)}
        </div>
      ))}
      {padBottom > 0 && <div style={{ height: padBottom }} />}
    </div>
  )
}
