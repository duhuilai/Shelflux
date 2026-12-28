import { useEffect, useRef, useState } from 'react'
import { askConfirm } from '@/stores/dialog-store'
import { toast } from '@/stores/toast-store'
import { validateQuickCommand } from '@/lib/quick-commands'
import type { QuickCommand } from '@/types'
import './QuickCommands.css'

/**
 * 快捷命令共享 UI 件（⌘K 面板与设置·快捷命令 tab 同结构，保证行为一致）。
 */

export function QcIcons() {
  return (
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden>
      <symbol id="qc-i-search" viewBox="0 0 24 24">
        <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
        <path d="M20 20l-3.5-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </symbol>
      <symbol id="qc-i-edit" viewBox="0 0 24 24">
        <path
          d="M4 20l1-4L16 5l3 3L8 19l-4 1z"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinejoin="round"
        />
      </symbol>
      <symbol id="qc-i-trash" viewBox="0 0 24 24">
        <path
          d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13M10 11v6M14 11v6"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </symbol>
      <symbol id="qc-i-send" viewBox="0 0 24 24">
        <path
          d="M4 12h12m0 0l-4-4m4 4l-4 4M20 5v14"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </symbol>
      <symbol id="qc-i-plus" viewBox="0 0 24 24">
        <path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </symbol>
      <symbol id="qc-i-terminal" viewBox="0 0 24 24">
        <rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor" strokeWidth="2" />
        <path d="M7 10l3 2.5L7 15M12 15h5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </symbol>
    </svg>
  )
}

export function SvgIcon({ id, size = 14 }: { id: string; size?: number }) {
  return (
    <svg width={size} height={size} aria-hidden style={{ display: 'block' }}>
      <use href={`#${id}`} />
    </svg>
  )
}

/** 删除统一走 askConfirm（danger），两个宿主共用同一段流程 */
export async function confirmDeleteQuickCommand(
  cmd: QuickCommand,
  remove: (id: string) => void
): Promise<void> {
  const ok = await askConfirm({
    title: '删除快捷命令',
    message: `确定删除「${cmd.name}」？此操作不可撤销。`,
    confirmText: '删除',
    danger: true
  })
  if (ok) {
    remove(cmd.id)
    toast.success('已删除快捷命令')
  }
}

export function QuickCommandRow({
  cmd,
  selected,
  onSelect,
  onEdit,
  onDelete,
  onSend,
  sendDisabled,
  sendTitle
}: {
  cmd: QuickCommand
  selected?: boolean
  onSelect?: () => void
  onEdit: () => void
  onDelete: () => void
  onSend?: () => void
  sendDisabled?: boolean
  sendTitle?: string
}) {
  return (
    <div
      className={`qc-row ${selected ? 'sel' : ''}`}
      role="option"
      aria-selected={selected}
      id={`qc-row-${cmd.id}`}
      tabIndex={-1}
      onClick={onSelect}
      onDoubleClick={sendDisabled || !onSend ? undefined : onSend}
    >
      <span className="qc-name" title={cmd.name}>
        {cmd.name}
      </span>
      <span className="qc-preview" title={cmd.content}>
        {cmd.content}
      </span>
      {!cmd.appendNewline && <span className="qc-tag">无换行</span>}
      <span className="qc-actions">
        <button
          className="icon-btn sm"
          title="编辑"
          aria-label="编辑命令"
          onClick={(e) => {
            e.stopPropagation()
            onEdit()
          }}
        >
          <SvgIcon id="qc-i-edit" />
        </button>
        <button
          className="icon-btn sm"
          title="删除"
          aria-label="删除命令"
          onClick={(e) => {
            e.stopPropagation()
            onDelete()
          }}
        >
          <SvgIcon id="qc-i-trash" />
        </button>
      </span>
      {onSend && (
        <button
          className="icon-btn sm qc-send"
          disabled={sendDisabled}
          title={sendDisabled ? sendTitle || '没有可用的终端' : '发送到当前终端 (⏎)'}
          aria-label="发送命令"
          onClick={(e) => {
            e.stopPropagation()
            if (!sendDisabled) onSend()
          }}
        >
          <SvgIcon id="qc-i-send" />
        </button>
      )}
    </div>
  )
}

export function QuickCommandEditor({
  initial,
  onCancel,
  onSave
}: {
  initial: QuickCommand
  onCancel: () => void
  onSave: (cmd: QuickCommand) => void
}) {
  const [name, setName] = useState(initial.name)
  const [content, setContent] = useState(initial.content)
  const [appendNewline, setAppendNewline] = useState(initial.appendNewline)
  const [error, setError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    nameRef.current?.focus()
    nameRef.current?.select()
  }, [])

  const save = () => {
    const err = validateQuickCommand({ name, content })
    if (err) {
      setError(err)
      return
    }
    onSave({ ...initial, name: name.trim(), content, appendNewline })
  }

  return (
    <div className="qc-editor" role="group" aria-label="编辑快捷命令">
      <div>
        <div className="qc-name-label" style={{ marginBottom: 4 }}>名称</div>
        <input
          ref={nameRef}
          type="text"
          value={name}
          placeholder="查看磁盘空间"
          onChange={(e) => {
            setName(e.target.value)
            setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              save()
            }
          }}
        />
      </div>
      <div>
        <div className="qc-name-label" style={{ marginBottom: 4 }}>内容</div>
        <textarea
          rows={3}
          value={content}
          placeholder="df -h"
          spellCheck={false}
          onChange={(e) => {
            setContent(e.target.value)
            setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              save()
            }
          }}
        />
      </div>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer', fontSize: 'var(--fs-md)' }}>
        <input type="checkbox" checked={appendNewline} onChange={(e) => setAppendNewline(e.target.checked)} />
        发送后追加换行
      </label>
      {error && (
        <div className="qc-error" role="alert">
          {error}
        </div>
      )}
      <div className="qc-editor-foot">
        <button className="btn outline" onClick={onCancel}>
          取消
        </button>
        <button className="btn primary" onClick={save}>
          保存
        </button>
      </div>
    </div>
  )
}

export function QuickCommandsEmpty({
  onCreate,
  buttonLabel = '创建第一条命令',
  hint = '把常用命令存起来，⌘K 一键发送'
}: {
  onCreate: () => void
  buttonLabel?: string
  hint?: string
}) {
  return (
    <div className="qc-empty">
      <div className="qc-empty-icon">
        <SvgIcon id="qc-i-terminal" size={32} />
      </div>
      <div className="qc-empty-title">还没有快捷命令</div>
      <div>{hint}</div>
      <button className="btn primary" onClick={onCreate} style={{ marginTop: 6 }}>
        {buttonLabel}
      </button>
    </div>
  )
}
