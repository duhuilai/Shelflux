import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/stores/ui-store'
import { useSettingsStore } from '@/stores/settings-store'
import { useTabStore } from '@/stores/tab-store'
import { useTerminalSessionStore, resolveSendTarget } from '@/stores/terminal-session-store'
import { hasOpenDialog } from '@/stores/dialog-store'
import { toast } from '@/stores/toast-store'
import {
  buildSendPayload,
  matchQuickCommands,
  newQuickCommand,
  removeQuickCommand,
  upsertQuickCommand
} from '@/lib/quick-commands'
import type { QuickCommand } from '@/types'
import {
  QuickCommandEditor,
  QuickCommandRow,
  QuickCommandsEmpty,
  SvgIcon,
  confirmDeleteQuickCommand
} from './QuickCommands'

/**
 * ⌘K 快捷命令面板（design-v1.1-ui §2.1）。
 * Raycast 式浮层：搜索 200ms debounce、↑↓ 选择、⏎ 发送到当前活动终端、
 * ⌘E 行内编辑、Esc 关闭（确认对话框优先，见 hasOpenDialog）。
 */
export function QuickCommandPalette() {
  const open = useAppStore((s) => s.quickCommandsOpen)
  const setOpen = useAppStore((s) => s.setQuickCommandsOpen)
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen)
  const commands = useSettingsStore((s) => s.quickCommands || [])
  const activeTabId = useTabStore((s) => s.activeId)
  // 订阅注册表变化，终端断开时发送按钮即时置灰
  useTerminalSessionStore((s) => s.handles)

  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [selIndex, setSelIndex] = useState(0)
  const [editing, setEditing] = useState<QuickCommand | null>(null)
  const [isNew, setIsNew] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const paletteRef = useRef<HTMLDivElement>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(null)

  const updateCommands = useCallback((next: QuickCommand[]) => {
    useSettingsStore.getState().update({ quickCommands: next })
  }, [])

  const filtered = useMemo(() => matchQuickCommands(commands, debounced), [commands, debounced])

  const sendTarget = resolveSendTarget(activeTabId)

  // 打开时记录触发元素，关闭后焦点归还
  useEffect(() => {
    if (open) {
      restoreFocusRef.current = document.activeElement as HTMLElement | null
      setQuery('')
      setDebounced('')
      setSelIndex(0)
      setEditing(null)
      requestAnimationFrame(() => inputRef.current?.focus())
    }
  }, [open])

  // 搜索 debounce 200ms（§2.1）
  useEffect(() => {
    if (query === debounced) return
    const t = setTimeout(() => setDebounced(query), 200)
    return () => clearTimeout(t)
  }, [query, debounced])

  // 列表变化后钳住选中索引
  useEffect(() => {
    setSelIndex((i) => Math.max(0, Math.min(i, filtered.length - 1)))
  }, [filtered.length])

  // 选中行滚动可见
  useEffect(() => {
    if (editing || !filtered.length) return
    const el = listRef.current?.querySelector(`#qc-row-${filtered[selIndex]?.id}`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [selIndex, filtered, editing])

  const close = useCallback(() => {
    setOpen(false)
    restoreFocusRef.current?.focus?.()
  }, [setOpen])

  const send = useCallback(
    (cmd: QuickCommand) => {
      const target = resolveSendTarget(useTabStore.getState().activeId)
      if (!target) {
        toast.error('发送失败', '没有可用的终端。请确认终端已连接后重试')
        return
      }
      try {
        target.write(buildSendPayload(cmd))
        const title = useTabStore.getState().tabs.find((t) => t.id === useTabStore.getState().activeId)?.title || '终端'
        setOpen(false)
        toast.success(`已发送到 ${title}`)
      } catch (err) {
        // 发送失败不关闭面板，便于重试（§2.1 error 态）
        const msg = err instanceof Error ? err.message : String(err)
        toast.error('发送失败', `${msg}。请确认终端已连接后重试`)
      }
    },
    [setOpen]
  )

  const startNew = useCallback(() => {
    setEditing(newQuickCommand())
    setIsNew(true)
  }, [])

  const startEdit = useCallback((cmd: QuickCommand) => {
    setEditing(cmd)
    setIsNew(false)
  }, [])

  const saveEditor = useCallback(
    (cmd: QuickCommand) => {
      updateCommands(upsertQuickCommand(commands, cmd))
      setEditing(null)
      setIsNew(false)
      requestAnimationFrame(() => inputRef.current?.focus())
    },
    [commands, updateCommands]
  )

  const cancelEditor = useCallback(() => {
    setEditing(null)
    setIsNew(false)
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [])

  // Esc 层级：确认对话框（hasOpenDialog）优先，其次编辑器返回列表，最后关面板
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || hasOpenDialog()) return
      e.stopPropagation()
      if (editing) {
        cancelEditor()
        return
      }
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, editing, cancelEditor, close])

  // 焦点陷阱：Tab / Shift+Tab 限定在面板内
  const trapTab = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key !== 'Tab') return
      const nodes = [
        ...paletteRef.current!.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ].filter((el) => el.offsetParent !== null)
      if (!nodes.length) return
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      const active = document.activeElement as HTMLElement | null
      if (e.shiftKey) {
        if (!active || active === first || !paletteRef.current?.contains(active)) {
          e.preventDefault()
          last.focus()
        }
      } else if (!active || active === last || !paletteRef.current?.contains(active)) {
        e.preventDefault()
        first.focus()
      }
    },
    []
  )

  const onListKeyDown = (e: React.KeyboardEvent) => {
    if (editing) {
      trapTab(e)
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelIndex((i) => Math.min(i + 1, filtered.length - 1))
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelIndex((i) => Math.max(i - 1, 0))
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      const cmd = filtered[selIndex]
      if (cmd && sendTarget) send(cmd)
      return
    }
    if ((e.metaKey || e.ctrlKey) && (e.key === 'e' || e.key === 'E')) {
      e.preventDefault()
      const cmd = filtered[selIndex]
      if (cmd) startEdit(cmd)
      return
    }
    trapTab(e)
  }

  if (!open) return null

  const selId = filtered[selIndex]?.id
  return (
    <div className="qc-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="qc-palette"
        ref={paletteRef}
        role="dialog"
        aria-label="快捷命令"
        onKeyDown={onListKeyDown}
      >
        {editing ? (
          <QuickCommandEditor
            key={editing.id}
            initial={editing}
            onCancel={cancelEditor}
            onSave={saveEditor}
          />
        ) : (
          <>
            <div className="qc-search">
              <SvgIcon id="qc-i-search" />
              <input
                ref={inputRef}
                placeholder="搜索或输入命令名…"
                value={query}
                spellCheck={false}
                role="combobox"
                aria-expanded="true"
                aria-controls="qc-list"
                aria-activedescendant={selId ? `qc-row-${selId}` : undefined}
                onChange={(e) => setQuery(e.target.value)}
              />
              <span className="qc-kbd">esc</span>
            </div>
            <div className="qc-list" id="qc-list" role="listbox" ref={listRef}>
              {commands.length === 0 ? (
                <QuickCommandsEmpty onCreate={startNew} />
              ) : filtered.length === 0 ? (
                <div className="qc-empty">
                  <div className="qc-empty-title">没有匹配项，换个关键词试试</div>
                  <button className="btn outline" onClick={() => setQuery('')} style={{ marginTop: 6 }}>
                    清除搜索
                  </button>
                </div>
              ) : (
                filtered.map((c, i) => (
                  <QuickCommandRow
                    key={c.id}
                    cmd={c}
                    selected={i === selIndex}
                    onSelect={() => {
                      setSelIndex(i)
                      inputRef.current?.focus()
                    }}
                    onEdit={() => startEdit(c)}
                    onDelete={() => void confirmDeleteQuickCommand(c, (id) => updateCommands(removeQuickCommand(commands, id)))}
                    onSend={() => send(c)}
                    sendDisabled={!sendTarget}
                    sendTitle="没有可用的终端"
                  />
                ))
              )}
            </div>
            <div className="qc-foot">
              <button className="btn primary sm" onClick={startNew} aria-label="新建快捷命令">
                + 新建
              </button>
              <button
                className="btn ghost sm"
                onClick={() => {
                  close()
                  setSettingsOpen(true, 'quickCommands')
                }}
              >
                管理…
              </button>
              <div className="qc-hints">
                <span className="qc-kbd">↑↓</span> 选择<span className="gap" />
                <span className="qc-kbd">⏎</span> 发送<span className="gap" />
                <span className="qc-kbd">⌘E</span> 编辑
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
