import { useEffect, useRef } from 'react'
import type { FileEntry } from '@/types'
import { formatBytes } from '@/lib/path'
import { FileIcon } from '@/components/FileIcon'
import { VirtualList } from '@/components/VirtualList'

const SearchSvg = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <circle cx="7" cy="7" r="4.2" />
    <path d="M10.2 10.2L13.5 13.5" />
  </svg>
)
const JumpSvg = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 8h9M8.5 4.5L12 8l-3.5 3.5M13.5 2.5v11" />
  </svg>
)
const DownloadSvg = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M8 2.5v8M4.5 7.5L8 11l3.5-3.5M3 13.5h10" />
  </svg>
)

export const SEARCH_DEPTHS = [1, 3, 5, 0] as const

export function RemoteSearchToolbarButton({
  active,
  disabled,
  onToggle
}: {
  active: boolean
  disabled: boolean
  onToggle: () => void
}) {
  return (
    <button
      className="icon-btn"
      aria-label="远端搜索"
      aria-pressed={active}
      title={disabled ? '未连接，无法搜索' : '远端搜索（递归文件名模式）'}
      disabled={disabled}
      onClick={onToggle}
      style={active ? { background: 'var(--surface-2)', color: 'var(--accent)' } : undefined}
    >
      <SearchSvg />
    </button>
  )
}

export interface SearchBarProps {
  pattern: string
  onPattern: (v: string) => void
  depth: number
  onDepth: (v: number) => void
  running: boolean
  root: string
  onSearch: () => void
  onCancel: () => void
  onClose: () => void
}

export function RemoteSearchBar({ pattern, onPattern, depth, onDepth, running, root, onSearch, onCancel, onClose }: SearchBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    inputRef.current?.focus()
  }, [])
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '6px 10px',
        borderBottom: '1px solid var(--line)',
        background: 'var(--surface)',
        flexShrink: 0
      }}
    >
      <input
        ref={inputRef}
        style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)' }}
        placeholder="远端文件名模式（如 *.log）"
        title={`搜索范围：${root}`}
        value={pattern}
        onChange={(e) => onPattern(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !running) onSearch()
          if (e.key === 'Escape') onClose()
        }}
      />
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-sm)', color: 'var(--text-2)', whiteSpace: 'nowrap', flexShrink: 0 }}>
        深度
        <select value={String(depth)} disabled={running} onChange={(e) => onDepth(Number(e.target.value))} style={{ minWidth: 68 }}>
          {SEARCH_DEPTHS.map((d) => (
            <option key={d} value={String(d)}>
              {d === 0 ? '不限' : String(d)}
            </option>
          ))}
        </select>
      </label>
      {running ? (
        <>
          <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-3)' }} aria-live="polite">
            搜索中…
          </span>
          <button className="btn sm ghost" onClick={onCancel}>
            取消
          </button>
        </>
      ) : (
        <>
          <button className="btn sm primary" onClick={onSearch} disabled={!pattern.trim()}>
            搜索
          </button>
          <button className="btn sm ghost" onClick={onClose}>
            取消
          </button>
        </>
      )}
    </div>
  )
}

export interface ResultsProps {
  running: boolean
  hits: FileEntry[]
  scanned: number
  error: string | null
  root: string
  onJump: (entry: FileEntry) => void
  onDownload: (entry: FileEntry) => void
  onClear: () => void
  onRetry: () => void
}

export function RemoteSearchResults({ running, hits, scanned, error, root, onJump, onDownload, onClear, onRetry }: ResultsProps) {
  return (
    <div
      className="remote-search-results"
      style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', borderLeft: '1px solid var(--line)' }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '0 10px',
          height: 30,
          borderBottom: '1px solid var(--line)',
          fontSize: 'var(--fs-sm)',
          color: 'var(--text-2)',
          flexShrink: 0
        }}
      >
        <span className="badge remote">远端搜索</span>
        <span style={{ fontFamily: 'var(--font-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={root}>
          {root}
        </span>
        <div style={{ flex: 1 }} />
        <span style={{ flexShrink: 0 }}>
          已找到 {hits.length}
          {scanned ? ` · 已扫描 ${scanned} 个目录` : ''}
        </span>
      </div>

      {running && (
        <div className="progress-bar" style={{ margin: '8px 10px', flexShrink: 0 }}>
          <div style={{ width: '40%', opacity: 0.5, animation: 'indeterminate 1.2s ease-in-out infinite' }} />
        </div>
      )}

      {error && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            margin: '8px 10px',
            padding: '0 10px',
            height: 32,
            flexShrink: 0,
            borderRadius: 6,
            background: 'var(--coral-soft)',
            color: 'var(--danger-text)',
            fontSize: 'var(--fs-sm)'
          }}
        >
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={error}>
            搜索失败：{error}。检查连接后重试
          </span>
          <button className="btn sm ghost" onClick={onRetry}>
            重试
          </button>
        </div>
      )}

      {!hits.length && !running && !error ? (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
          <div style={{ color: 'var(--text-3)', fontSize: 'var(--fs-md)' }}>没有匹配项</div>
          <button className="btn sm" onClick={onClear}>
            清除搜索
          </button>
        </div>
      ) : (
        <VirtualList
          items={hits}
          rowHeight={28}
          renderRow={(h) => (
            <div
              className="sftp-grid-row"
              style={{ display: 'flex', alignItems: 'center', gap: 8, height: 28, padding: '0 10px', fontSize: 'var(--fs-sm)', minWidth: 0 }}
              title={h.path}
            >
              <FileIcon kind={h.kind} name={h.name} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, flexShrink: 1, maxWidth: '38%' }}>
                {h.name}
              </span>
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  color: 'var(--text-2)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 'var(--fs-sm)'
                }}
              >
                {h.path}
              </span>
              <span style={{ color: 'var(--text-3)', flexShrink: 0, width: 64, textAlign: 'right' }}>
                {h.kind === 'dir' ? '-' : formatBytes(h.size)}
              </span>
              <button className="icon-btn" aria-label="跳转到所在目录" title="跳转" onClick={() => onJump(h)} style={{ width: 22, height: 22, flexShrink: 0 }}>
                <JumpSvg />
              </button>
              <button className="icon-btn" aria-label="下载此文件" title="下载" disabled={h.kind === 'dir'} onClick={() => onDownload(h)} style={{ width: 22, height: 22, flexShrink: 0 }}>
                <DownloadSvg />
              </button>
            </div>
          )}
        />
      )}
    </div>
  )
}
