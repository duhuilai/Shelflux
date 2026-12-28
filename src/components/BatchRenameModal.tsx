import { useEffect, useMemo, useRef, useState } from 'react'
import { planBatchRename, type RenameMode, type RenamePlan } from '@/lib/batch-rename'
import { VirtualList } from '@/components/VirtualList'

export interface BatchRenameTarget {
  /** 旧名 */
  name: string
  /** 完整路径（远端或本地） */
  path: string
}

interface Props {
  open: boolean
  side: 'local' | 'remote'
  /** 当前目录内全部文件名（用于与未选中文件撞名检测） */
  allNames: string[]
  targets: BatchRenameTarget[]
  onClose: () => void
  /** 执行一条重命名；失败抛错 */
  onApply: (fromPath: string, toName: string) => Promise<void>
  onDone: (okCount: number, skipCount: number) => void
}

const MODES: { key: RenameMode; label: string }[] = [
  { key: 'findreplace', label: '查找替换' },
  { key: 'regex', label: '正则' },
  { key: 'affix', label: '前后缀' }
]

const ArrowSvg = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="var(--text-3)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
    <path d="M2.5 8h10M9.5 4.5L13 8l-3.5 3.5" />
  </svg>
)
const WarnSvg = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="var(--danger-text)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
    <path d="M8 2L14.5 13.5h-13L8 2zM8 6.5v3.2M8 11.6v.1" />
  </svg>
)
const SpinSvg = () => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    style={{ animation: 'indeterminate 1.2s linear infinite' }}
  >
    <path d="M8 1.5a6.5 6.5 0 1 1-6.5 6.5" />
  </svg>
)

export function BatchRenameModal({ open, side, allNames, targets, onClose, onApply, onDone }: Props) {
  const [mode, setMode] = useState<RenameMode>('findreplace')
  const [find, setFind] = useState('')
  const [replace, setReplace] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(true)
  const [multiline, setMultiline] = useState(false)
  const [debounced, setDebounced] = useState({ find: '', replace: '' })
  const [running, setRunning] = useState(false)
  const [rowErrors, setRowErrors] = useState<Map<string, string>>(new Map())
  const [retryRows, setRetryRows] = useState<RenamePlan | null>(null)
  const closedRef = useRef(false)

  // 200ms debounce 预览
  useEffect(() => {
    if (!open) return
    const t = setTimeout(() => setDebounced({ find, replace }), 200)
    return () => clearTimeout(t)
  }, [find, replace, open])

  useEffect(() => {
    if (open) {
      closedRef.current = false
      setRowErrors(new Map())
      setRetryRows(null)
      setDebounced({ find: '', replace: '' })
      setRunning(false)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !running) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, running, onClose])

  const plan = useMemo(() => {
    if (!targets.length) return null
    const selected = new Set(targets.map((t) => t.name))
    const others = allNames.filter((n) => !selected.has(n))
    return planBatchRename(
      targets.map((t) => ({ name: t.name })),
      others,
      { mode, find: debounced.find, replace: debounced.replace, caseSensitive, multiline }
    )
  }, [targets, allNames, mode, debounced, caseSensitive, multiline])

  const display = retryRows ?? plan
  const pathByName = useMemo(() => new Map(targets.map((t) => [t.name, t.path])), [targets])

  if (!open) return null

  const run = async (rows: RenamePlan | null) => {
    if (!rows) return
    const todo = rows.rows.filter((r) => !r.conflict && !r.unchanged && r.to !== r.from)
    if (!todo.length) return
    setRunning(true)
    const errs = new Map(rowErrors)
    let done = 0
    for (const r of todo) {
      const fromPath = pathByName.get(r.from)
      if (!fromPath) continue
      try {
        await onApply(fromPath, r.to)
        errs.delete(r.from)
        done++
      } catch (err) {
        errs.set(r.from, err instanceof Error ? err.message : String(err))
      }
    }
    setRunning(false)
    if (errs.size) {
      setRowErrors(new Map(errs))
      // 仅保留失败行供重试
      setRetryRows({
        rows: rows.rows.filter((r) => errs.has(r.from)),
        ok: [...errs.keys()].length,
        conflicts: 0
      })
      onDone(done, errs.size)
    } else {
      onDone(done, rows.conflicts)
      onClose()
    }
  }

  const regexInvalid = plan?.error
  const actionable = display?.rows.filter((r) => !r.conflict && !r.unchanged && r.to !== r.from).length ?? 0

  return (
    <div className="modal-overlay" onClick={() => !running && onClose()}>
      <div
        className="modal"
        style={{ width: 640, height: 'min(560px, calc(100vh - 48px))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">批量重命名（{targets.length} 个文件）</div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0 }}>
          <div
            role="group"
            aria-label="重命名模式"
            style={{
              display: 'inline-flex',
              gap: 4,
              padding: 2,
              background: 'var(--surface-2)',
              borderRadius: 8
            }}
          >
            {MODES.map((m) => (
              <button
                key={m.key}
                className={`btn sm ${mode === m.key ? 'primary' : 'ghost'}`}
                aria-pressed={mode === m.key}
                onClick={() => {
                  setMode(m.key)
                  setRetryRows(null)
                }}
                disabled={running}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span style={{ width: 52, fontSize: 'var(--fs-sm)', color: 'var(--text-2)', flexShrink: 0 }}>
              {mode === 'affix' ? '前缀' : mode === 'regex' ? '正则' : '查找'}
            </span>
            <input
              autoFocus
              style={{
                flex: 1,
                minWidth: 0,
                fontFamily: 'var(--font-mono)',
                ...(regexInvalid && mode === 'regex' ? { borderColor: 'var(--coral)' } : {})
              }}
              value={find}
              disabled={running}
              placeholder={mode === 'regex' ? '如 ^IMG_(\\d+)' : mode === 'affix' ? '加在文件名前' : ''}
              onChange={(e) => {
                setFind(e.target.value)
                setRetryRows(null)
              }}
            />
            <span style={{ width: 44, fontSize: 'var(--fs-sm)', color: 'var(--text-2)', flexShrink: 0, textAlign: 'right' }}>
              {mode === 'affix' ? '后缀' : '替换为'}
            </span>
            <input
              style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)' }}
              value={replace}
              disabled={running}
              placeholder={mode === 'regex' ? '如 2026-$1' : mode === 'affix' ? '加在文件名后' : ''}
              onChange={(e) => {
                setReplace(e.target.value)
                setRetryRows(null)
              }}
            />
          </div>
          {regexInvalid && (
            <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--danger-text)', marginTop: -6 }}>正则无效：{regexInvalid}</div>
          )}

          <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 'var(--fs-sm)', cursor: 'pointer' }}>
              <input type="checkbox" checked={caseSensitive} disabled={running} onChange={(e) => setCaseSensitive(e.target.checked)} />
              区分大小写
            </label>
            {mode === 'regex' && (
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 'var(--fs-sm)', cursor: 'pointer' }}>
                <input type="checkbox" checked={multiline} disabled={running} onChange={(e) => setMultiline(e.target.checked)} />
                多行
              </label>
            )}
          </div>

          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-2)', borderTop: '1px solid var(--line)', paddingTop: 8 }}>
            {retryRows
              ? `重试失败项（${actionable} 项）`
              : `预览（${plan ? plan.ok : 0} 项可执行${plan && plan.conflicts ? `，${plan.conflicts} 项冲突跳过` : ''}）`}
          </div>

          {plan && plan.conflicts > 0 && !retryRows && (
            <div
              style={{
                height: 32,
                display: 'flex',
                alignItems: 'center',
                padding: '0 10px',
                borderRadius: 6,
                background: 'var(--coral-soft)',
                color: 'var(--danger-text)',
                fontSize: 'var(--fs-sm)',
                flexShrink: 0
              }}
            >
              {plan.conflicts} 项冲突已跳过：新名称重复或含非法字符
            </div>
          )}

          <div
            role="list"
            aria-label={`${side === 'local' ? '本地' : '远端'}重命名预览`}
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              border: '1px solid var(--line)',
              borderRadius: 6,
              background: 'var(--surface-2)'
            }}
          >
            {display && display.rows.length > 0 ? (
              <VirtualList
                items={display.rows}
                rowHeight={32}
                renderRow={(r) => {
                const err = rowErrors.get(r.from)
                const isConflict = !!r.conflict || !!err
                return (
                  <div
                    className="rename-row"
                    title={r.conflict || err || `${r.from} → ${r.to}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      height: 32,
                      padding: '0 10px',
                      fontSize: 'var(--fs-sm)',
                      background: isConflict ? 'var(--coral-soft)' : 'transparent',
                      borderBottom: '1px solid var(--line)'
                    }}
                  >
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        color: 'var(--text-2)'
                      }}
                    >
                      {r.from}
                    </span>
                    {!r.unchanged && <ArrowSvg />}
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        color: isConflict ? 'var(--danger-text)' : 'var(--text)'
                      }}
                    >
                      {isConflict && <WarnSvg />}
                      {r.to}
                    </span>
                    <span style={{ width: 96, flexShrink: 0, textAlign: 'right', fontSize: 'var(--fs-sm)', color: 'var(--danger-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.conflict || (err ? `失败：${err}` : r.unchanged ? '' : '')}
                    </span>
                  </div>
                )
                }}
              />
            ) : (
              <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-3)', fontSize: 'var(--fs-sm)' }}>
                {find || mode === 'affix' ? '没有匹配项' : '输入查找内容后显示预览'}
              </div>
            )}
          </div>
        </div>
        <div className="modal-footer">
          <div className="spacer" />
          <button className="btn" onClick={onClose} disabled={running}>
            取消
          </button>
          {retryRows ? (
            <button className="btn primary" onClick={() => void run(retryRows)} disabled={running || actionable === 0}>
              {running && <SpinSvg />} 重试失败项
            </button>
          ) : (
            <button className="btn primary" onClick={() => void run(plan)} disabled={running || actionable === 0 || !!regexInvalid}>
              {running && <SpinSvg />} 重命名 {actionable} 项{plan && plan.conflicts ? `（跳过 ${plan.conflicts}）` : ''}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
