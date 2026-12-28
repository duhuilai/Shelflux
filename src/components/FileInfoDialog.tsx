import { useEffect, useMemo, useState } from 'react'
import { api } from '@/lib/ipc'
import { formatBytes, formatDateTime } from '@/lib/path'
import { toast } from '@/stores/toast-store'
import type { FileEntry, Server } from '@/types'

const RWX_ROWS: { label: string; bits: [number, number, number] }[] = [
  { label: '属主', bits: [0o400, 0o200, 0o100] },
  { label: '属组', bits: [0o040, 0o020, 0o010] },
  { label: '其他', bits: [0o004, 0o002, 0o001] }
]
const RWX_COLS = ['读', '写', '执行']
const SPECIALS: { label: string; bit: number }[] = [
  { label: 'setuid', bit: 0o4000 },
  { label: 'setgid', bit: 0o2000 },
  { label: 'sticky', bit: 0o1000 }
]

/**
 * 属性与权限（Transmit 式 Get Info）：基本信息 + rwx 权限勾选 + 八进制 + 递归 + 目录大小。
 * side=local 用 fs；side=remote 用 sftp/ssh。
 */
export function FileInfoDialog({
  side,
  server,
  items,
  onClose,
  onApplied
}: {
  side: 'local' | 'remote'
  server: Server
  items: FileEntry[]
  onClose: () => void
  onApplied: () => void
}) {
  const single = items.length === 1 ? items[0] : null
  const first = items[0]
  const initialMode = (first?.permissions ?? (first?.kind === 'dir' ? 0o755 : 0o644)) & 0o7777
  const [mode, setMode] = useState(initialMode)
  const [octalText, setOctalText] = useState(initialMode.toString(8).padStart(3, '0'))
  const [recursive, setRecursive] = useState(false)
  const [applying, setApplying] = useState(false)
  const [linkTarget, setLinkTarget] = useState<string | null>(null)
  const [size, setSize] = useState<{ state: 'idle' | 'running' | 'done' | 'error'; value?: number; error?: string }>({
    state: 'idle'
  })

  const mixed = useMemo(() => new Set(items.map((i) => (i.permissions ?? 0) & 0o7777)).size > 1, [items])
  const hasDir = items.some((i) => i.kind === 'dir')
  const octal = mode.toString(8).padStart(3, '0')

  useEffect(() => {
    setOctalText(octal)
  }, [octal])

  useEffect(() => {
    if (!single || !single.isSymlink || side !== 'remote') return
    void api
      .sftpReadlink(server, single.path)
      .then(setLinkTarget)
      .catch(() => setLinkTarget(null))
  }, [single, side, server])

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])

  const toggle = (bit: number) => setMode((m) => (m & bit ? m & ~bit : m | bit))

  const commitOctal = (v: string) => {
    setOctalText(v)
    if (/^[0-7]{3,4}$/.test(v)) setMode(parseInt(v, 8) & 0o7777)
  }

  const calcSize = async () => {
    if (!single) return
    setSize({ state: 'running' })
    try {
      const v = side === 'local' ? await api.localDirSize(single.path) : await api.remoteDirSize(server, single.path)
      setSize({ state: 'done', value: v })
    } catch (err) {
      setSize({ state: 'error', error: err instanceof Error ? err.message : String(err) })
    }
  }

  const apply = async () => {
    const failures: string[] = []
    setApplying(true)
    for (const it of items) {
      try {
        if (side === 'local') {
          await api.localChmod(it.path, mode)
          if (recursive && it.kind === 'dir') await api.localChmodRecursive(it.path, mode)
        } else {
          await api.sftpChmod(server, it.path, mode)
          if (recursive && it.kind === 'dir') await api.remoteChmodRecursive(server, it.path, mode)
        }
      } catch (err) {
        failures.push(`${it.name}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    setApplying(false)
    if (failures.length) {
      toast.error(`部分失败（${failures.length}/${items.length}）`, failures[0])
      onApplied()
      return
    }
    toast.success(items.length > 1 ? `已更新 ${items.length} 项权限` : '已更新权限')
    onApplied()
    onClose()
  }

  const rowStyle = {
    display: 'flex',
    gap: 12,
    padding: '6px 0',
    borderBottom: '1px solid var(--line)',
    fontSize: 'var(--fs-md)'
  } as const

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal file-info-modal" style={{ width: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">属性与权限</div>
        <div className="modal-body" style={{ userSelect: 'text', maxHeight: '70vh', overflow: 'auto' }}>
          <div style={rowStyle}>
            <div style={{ width: 88, color: 'var(--text-2)', flexShrink: 0 }}>名称</div>
            <div style={{ flex: 1, minWidth: 0, wordBreak: 'break-all' }}>
              {single ? single.name : `已选择 ${items.length} 项`}
            </div>
          </div>
          {single && (
            <div style={rowStyle}>
              <div style={{ width: 88, color: 'var(--text-2)', flexShrink: 0 }}>路径</div>
              <div style={{ flex: 1, minWidth: 0, wordBreak: 'break-all', fontFamily: 'var(--font-mono)' }}>
                {single.path}
              </div>
            </div>
          )}
          <div style={rowStyle}>
            <div style={{ width: 88, color: 'var(--text-2)', flexShrink: 0 }}>类型</div>
            <div style={{ flex: 1 }}>
              {single
                ? single.kind === 'dir'
                  ? '文件夹'
                  : single.isSymlink
                    ? '符号链接'
                    : '文件'
                : items.some((i) => i.kind === 'dir')
                  ? '混合（含文件夹）'
                  : '文件'}
            </div>
          </div>
          <div style={rowStyle}>
            <div style={{ width: 88, color: 'var(--text-2)', flexShrink: 0 }}>大小</div>
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 10 }}>
              <span>
                {single
                  ? single.kind === 'dir'
                    ? size.state === 'done'
                      ? formatBytes(size.value ?? 0)
                      : size.state === 'running'
                        ? '计算中…'
                        : size.state === 'error'
                          ? `计算失败：${size.error}`
                          : '—'
                    : formatBytes(single.size)
                  : '—'}
              </span>
              {single?.kind === 'dir' && (
                <button className="btn sm ghost" disabled={size.state === 'running'} onClick={calcSize}>
                  计算目录大小
                </button>
              )}
            </div>
          </div>
          {single?.modified !== undefined && (
            <div style={rowStyle}>
              <div style={{ width: 88, color: 'var(--text-2)', flexShrink: 0 }}>修改时间</div>
              <div style={{ flex: 1 }}>{formatDateTime(single.modified)}</div>
            </div>
          )}
          {single && (single.uid !== undefined || single.gid !== undefined) && (
            <div style={rowStyle}>
              <div style={{ width: 88, color: 'var(--text-2)', flexShrink: 0 }}>属主/组</div>
              <div style={{ flex: 1, fontFamily: 'var(--font-mono)' }}>
                {single.uid ?? '?'} / {single.gid ?? '?'}
              </div>
            </div>
          )}
          {linkTarget && (
            <div style={rowStyle}>
              <div style={{ width: 88, color: 'var(--text-2)', flexShrink: 0 }}>链接目标</div>
              <div style={{ flex: 1, minWidth: 0, wordBreak: 'break-all', fontFamily: 'var(--font-mono)' }}>
                {linkTarget}
              </div>
            </div>
          )}

          <div style={{ marginTop: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 'var(--fs-md)' }}>权限</div>
              {mixed && (
                <span style={{ color: 'var(--text-2)', fontSize: 'var(--fs-sm)' }}>
                  所选项目权限不同，应用后将统一为下方设置
                </span>
              )}
            </div>
            <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <table style={{ borderCollapse: 'collapse', fontSize: 'var(--fs-sm)' }}>
                <thead>
                  <tr>
                    <th style={{ width: 48 }} />
                    {RWX_COLS.map((c) => (
                      <th key={c} style={{ width: 48, color: 'var(--text-2)', fontWeight: 500, paddingBottom: 4 }}>
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {RWX_ROWS.map((row) => (
                    <tr key={row.label}>
                      <td style={{ color: 'var(--text-2)', paddingRight: 6 }}>{row.label}</td>
                      {row.bits.map((bit, i) => (
                        <td key={i} style={{ textAlign: 'center', padding: '3px 0' }}>
                          <input
                            type="checkbox"
                            checked={(mode & bit) !== 0}
                            onChange={() => toggle(bit)}
                            aria-label={`${row.label}${RWX_COLS[i]}`}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 'var(--fs-sm)' }}>
                {SPECIALS.map((s) => (
                  <label key={s.bit} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input type="checkbox" checked={(mode & s.bit) !== 0} onChange={() => toggle(s.bit)} />
                    {s.label}
                  </label>
                ))}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-2)' }}>八进制</label>
                <input
                  className="file-info-octal"
                  style={{ width: 88, fontFamily: 'var(--font-mono)' }}
                  value={octalText}
                  onChange={(e) => commitOctal(e.target.value.trim())}
                  maxLength={4}
                  aria-label="八进制权限"
                />
              </div>
            </div>
            {hasDir && (
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12, fontSize: 'var(--fs-sm)' }}>
                <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} />
                同时应用到文件夹内所有内容（递归）
              </label>
            )}
          </div>
        </div>
        <div className="modal-footer">
          <div className="spacer" />
          <button className="btn" onClick={onClose} disabled={applying}>
            取消
          </button>
          <button className="btn primary file-info-apply" onClick={apply} disabled={applying}>
            {applying ? '应用中…' : items.length > 1 ? `应用到 ${items.length} 项` : '应用'}
          </button>
        </div>
      </div>
    </div>
  )
}