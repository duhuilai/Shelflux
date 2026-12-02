import { useEffect, useState } from 'react'
import { api } from '@/lib/ipc'
import { FileIcon } from '@/components/FileIcon'
import { isThumbCandidate } from '@/lib/quicklook'
import type { Server, ThumbResult } from '@/types'

type State = { status: 'loading' } | { status: 'ok'; dataUrl: string } | { status: 'fail' }

/**
 * 图片缩略图（网格 cell 用）。
 * 加载=surface-2 pulse 占位；成功=object-fit cover；
 * 失败/非图片=文件类型线性图标 28 居中 + title「缩略图不可用」。
 */
export function Thumb({
  side,
  server,
  kind,
  name,
  path,
  mtime,
  size,
  box
}: {
  side: 'local' | 'remote'
  server: Server
  kind: string
  name: string
  path: string
  mtime?: number
  size?: number
  box: number
}) {
  const candidate = kind !== 'dir' && isThumbCandidate(name, size, side === 'remote')
  const [st, setSt] = useState<State | null>(candidate ? { status: 'loading' } : null)

  useEffect(() => {
    if (!candidate) {
      setSt(null)
      return
    }
    let alive = true
    setSt({ status: 'loading' })
    const p: Promise<ThumbResult> =
      side === 'local'
        ? api.thumbLocal(path, mtime || 0, size || 0)
        : api.thumbRemote(server, path, mtime || 0, size || 0)
    p.then((r) => {
      if (!alive) return
      setSt(r.status === 'ok' && r.dataUrl ? { status: 'ok', dataUrl: r.dataUrl } : { status: 'fail' })
    }).catch(() => {
      if (alive) setSt({ status: 'fail' })
    })
    return () => {
      alive = false
    }
  }, [candidate, side, path, mtime, size, server])

  const wrap = (node: React.ReactNode, title?: string) => (
    <div
      title={title}
      style={{
        width: box,
        height: box,
        flexShrink: 0,
        borderRadius: 8,
        display: 'grid',
        placeItems: 'center',
        overflow: 'hidden'
      }}
    >
      {node}
    </div>
  )

  if (!candidate || st === null) {
    return wrap(<FileIcon kind={kind} name={name} size={Math.min(28, box)} />)
  }
  if (st.status === 'loading') {
    return (
      <div
        style={{
          width: box,
          height: box,
          flexShrink: 0,
          borderRadius: 8,
          background: 'var(--surface-2)',
          animation: 'pulse 1.2s ease-in-out infinite'
        }}
      />
    )
  }
  if (st.status === 'ok') {
    return (
      <img
        src={st.dataUrl}
        width={box}
        height={box}
        alt=""
        draggable={false}
        style={{ borderRadius: 8, objectFit: 'cover', flexShrink: 0, display: 'block' }}
      />
    )
  }
  return wrap(<FileIcon kind={kind} name={name} size={28} />, '缩略图不可用')
}
