import { useEffect, useState } from 'react'
import { api } from '@/lib/ipc'
import { FileIcon } from '@/components/FileIcon'
import { neighborFile, previewKind } from '@/lib/quicklook'
import { formatBytes, formatDateTime } from '@/lib/path'
import type { FileEntry, Server } from '@/types'

type QLState =
  | { status: 'loading' }
  | { status: 'image'; dataUrl: string }
  | { status: 'text'; text: string; truncated: boolean; size: number }
  | { status: 'other' }
  | { status: 'error'; message: string }

const ChevronLeft = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
    <path d="M10 3 5 8l5 5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)
const ChevronRight = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
    <path d="m6 3 5 5-5 5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)
const CloseX = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
    <path d="m4 4 8 8M12 4l-8 8" strokeLinecap="round" />
  </svg>
)
const Spinner = () => (
  <svg
    width="22"
    height="22"
    viewBox="0 0 16 16"
    fill="none"
    stroke="var(--accent)"
    strokeWidth="1.6"
    style={{ animation: 'spin 0.9s linear infinite' }}
    aria-hidden
  >
    <path d="M8 1.5a6.5 6.5 0 1 0 6.5 6.5" strokeLinecap="round" />
  </svg>
)

/**
 * QuickLook 预览浮层（§2.9）：图片 / 文本（只读头部 256KB）/ 其他类型空态。
 * Esc/空格/遮罩/× 关闭；左右方向键或 ‹ › 切换同目录上/下一个文件。
 */
export function QuickLookModal({
  side,
  server,
  entry,
  siblings,
  onClose,
  onOpenDefault
}: {
  side: 'local' | 'remote'
  server: Server
  entry: FileEntry
  siblings: FileEntry[]
  onClose: () => void
  onOpenDefault: (item: FileEntry) => void
}) {
  const [curPath, setCurPath] = useState(entry.path)
  const [nonce, setNonce] = useState(0)
  const [st, setSt] = useState<QLState>({ status: 'loading' })

  const cur = siblings.find((e) => e.path === curPath) || entry
  const kind = previewKind(cur.name)

  // 关闭后焦点回文件列表
  useEffect(
    () => () => {
      const el = document.querySelector(
        `.sftp-panel-col[data-side="${side}"] .sftp-files-list`
      ) as HTMLElement | null
      el?.focus({ preventScroll: true })
    },
    [side]
  )

  useEffect(() => {
    let alive = true
    if (kind === 'other') {
      setSt({ status: 'other' })
      return
    }
    setSt({ status: 'loading' })
    const isRemote = side === 'remote'
    const p =
      kind === 'image'
        ? isRemote
          ? api.previewImageRemote(server, cur.path).then((dataUrl) => ({ status: 'image' as const, dataUrl }))
          : api.previewImageLocal(cur.path).then((dataUrl) => ({ status: 'image' as const, dataUrl }))
        : isRemote
          ? api.previewTextRemote(server, cur.path).then((r) => ({
              status: 'text' as const,
              text: r.text,
              truncated: r.truncated,
              size: r.size
            }))
          : api.previewTextLocal(cur.path).then((r) => ({
              status: 'text' as const,
              text: r.text,
              truncated: r.truncated,
              size: r.size
            }))
    p.then((r) => {
      if (alive) setSt(r)
    }).catch((err) => {
      if (alive) {
        setSt({ status: 'error', message: err instanceof Error ? err.message : String(err) })
      }
    })
    return () => {
      alive = false
    }
  }, [kind, side, server, cur.path, nonce])

  const prev = neighborFile(siblings, curPath, -1)
  const next = neighborFile(siblings, curPath, 1)

  const go = (delta: -1 | 1) => {
    const hit = neighborFile(siblings, curPath, delta)
    if (hit) setCurPath(hit.path)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      if (e.key === 'Escape' || e.key === ' ' || e.code === 'Space') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        e.stopPropagation()
        go(-1)
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        e.stopPropagation()
        go(1)
      }
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  })

  const openQuickLook = () => {
    void api.quicklookOpen(side === 'remote' ? server : null, cur.path).catch((err) => {
      setSt({ status: 'error', message: err instanceof Error ? err.message : String(err) })
    })
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-label={`预览 ${cur.name}`}
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(860px, 80vw)',
          maxWidth: 'min(860px, 80vw)',
          maxHeight: '80vh',
          background: 'var(--elevated)',
          borderRadius: 14,
          boxShadow: 'var(--shadow-lg)',
          display: 'flex',
          flexDirection: 'column',
          padding: 0,
          overflow: 'hidden'
        }}
      >
        {/* header 44px */}
        <div
          style={{
            height: 44,
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '0 12px',
            borderBottom: '1px solid var(--line)'
          }}
        >
          <button
            className="icon-btn sm"
            aria-label="上一个文件"
            disabled={!prev}
            style={{ opacity: prev ? 1 : 0.4 }}
            onClick={() => go(-1)}
          >
            <ChevronLeft />
          </button>
          <button
            className="icon-btn sm"
            aria-label="下一个文件"
            disabled={!next}
            style={{ opacity: next ? 1 : 0.4 }}
            onClick={() => go(1)}
          >
            <ChevronRight />
          </button>
          <FileIcon kind={cur.kind} name={cur.name} />
          <span
            style={{
              fontSize: 'var(--fs-md)',
              fontWeight: 550,
              color: 'var(--text)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              minWidth: 0
            }}
          >
            {cur.name}
          </span>
          <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-2)', flexShrink: 0 }}>
            {formatBytes(cur.size || 0)}
            {cur.modified ? ` · ${formatDateTime(cur.modified)}` : ''}
          </span>
          <div style={{ flex: 1 }} />
          <button className="btn sm outline" onClick={() => onOpenDefault(cur)}>
            用默认应用打开
          </button>
          <button className="icon-btn sm" aria-label="关闭预览" onClick={onClose}>
            <CloseX />
          </button>
        </div>

        {/* body */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            background: 'var(--bg-deep)'
          }}
        >
          {st.status === 'loading' && (
            <div style={{ flex: 1, display: 'grid', placeItems: 'center' }}>
              <Spinner />
            </div>
          )}
          {st.status === 'image' && (
            <div
              style={{
                flex: 1,
                minHeight: 0,
                display: 'grid',
                placeItems: 'center',
                padding: 16,
                overflow: 'hidden'
              }}
            >
              <img
                src={st.dataUrl}
                alt={cur.name}
                draggable={false}
                style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
              />
            </div>
          )}
          {st.status === 'text' &&
            (st.size === 0 ? (
              <div
                style={{
                  flex: 1,
                  display: 'grid',
                  placeItems: 'center',
                  color: 'var(--text-3)',
                  fontSize: 'var(--fs-sm)'
                }}
              >
                文件为空
              </div>
            ) : (
              <>
                <pre
                  style={{
                    flex: 1,
                    minHeight: 0,
                    overflow: 'auto',
                    margin: 0,
                    padding: 16,
                    fontFamily: 'var(--font-mono)',
                    fontSize: 'var(--fs-sm)',
                    lineHeight: 1.55,
                    color: 'var(--text)',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word'
                  }}
                >
                  {st.text}
                </pre>
                {st.truncated && (
                  <div
                    style={{
                      flexShrink: 0,
                      padding: '6px 16px',
                      fontSize: 'var(--fs-sm)',
                      color: 'var(--text-2)',
                      borderTop: '1px solid var(--line)',
                      background: 'var(--elevated)'
                    }}
                  >
                    仅显示前 256 KB，完整内容请用默认应用打开
                  </div>
                )}
              </>
            ))}
          {st.status === 'other' && (
            <div
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 12
              }}
            >
              <FileIcon kind={cur.kind} name={cur.name} size={40} />
              <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-2)' }}>该类型暂不支持内置预览</div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn sm primary" onClick={openQuickLook}>
                  用系统 QuickLook 打开
                </button>
                <button className="btn sm outline" onClick={() => onOpenDefault(cur)}>
                  用默认应用打开
                </button>
              </div>
            </div>
          )}
          {st.status === 'error' && (
            <div
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 10,
                padding: 24
              }}
            >
              <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--danger-text)' }}>预览失败：{st.message}</div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn sm outline" onClick={() => setNonce((n) => n + 1)}>
                  重试
                </button>
                <button className="btn sm outline" onClick={() => onOpenDefault(cur)}>
                  用默认应用打开
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
