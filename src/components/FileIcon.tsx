import { useEffect, useState } from 'react'
import { api } from '@/lib/ipc'
import { extname } from '@/lib/path'

/** module-level cache so list re-renders don't re-ask main */
const iconCache = new Map<string, string | null>()
const inflight = new Map<string, Promise<string | null>>()

function cacheKey(kind: string, name: string): string {
  if (kind === 'dir') return 'dir'
  if (kind === 'symlink') return 'link:' + (extname(name) || '')
  return 'ext:' + (extname(name) || '')
}

function fetchSystemIcon(kind: string, name: string): Promise<string | null> {
  const key = cacheKey(kind, name)
  if (iconCache.has(key)) return Promise.resolve(iconCache.get(key)!)
  const pending = inflight.get(key)
  if (pending) return pending
  const p = api
    .getFileIcon(kind === 'dir' ? 'dir' : 'file', name)
    .then((url) => {
      iconCache.set(key, url || null)
      inflight.delete(key)
      return url || null
    })
    .catch(() => {
      iconCache.set(key, null)
      inflight.delete(key)
      return null
    })
  inflight.set(key, p)
  return p
}

/** Preload OS icons for a batch of file entries (call after directory list loads) */
export function prewarmFileIcons(entries: { kind: string; name: string }[]): void {
  const seen = new Set<string>()
  for (const e of entries) {
    const key = cacheKey(e.kind, e.name)
    if (seen.has(key) || iconCache.has(key)) continue
    seen.add(key)
    void fetchSystemIcon(e.kind, e.name)
  }
}

/* Fallback SVG — brand blue family from app logo; semantic accents kept where needed */
const FALLBACK_COLORS: Record<string, string> = {
  dir: '#3b82f6',
  link: '#60a5fa',
  pdf: '#ef4444',
  word: '#2563eb',
  excel: '#059669',
  ppt: '#ea580c',
  code: '#2563eb',
  archive: '#7c3aed',
  image: '#3b82f6',
  def: '#60a5fa'
}

function fallbackCat(kind: string, name: string): string {
  if (kind === 'dir') return 'dir'
  if (kind === 'symlink') return 'link'
  const e = extname(name)
  if (['pdf'].includes(e)) return 'pdf'
  if (['doc', 'docx', 'rtf'].includes(e)) return 'word'
  if (['xls', 'xlsx', 'csv'].includes(e)) return 'excel'
  if (['ppt', 'pptx'].includes(e)) return 'ppt'
  if (['js', 'ts', 'py', 'json', 'sh', 'go', 'rs', 'java'].includes(e)) return 'code'
  if (['zip', 'rar', '7z', 'gz', 'tar'].includes(e)) return 'archive'
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'].includes(e)) return 'image'
  return 'def'
}

export function FileIcon({ kind, name, size = 16 }: { kind: string; name: string; size?: number }) {
  const key = cacheKey(kind, name)
  const [url, setUrl] = useState<string | null>(() => iconCache.get(key) ?? null)

  useEffect(() => {
    let alive = true
    fetchSystemIcon(kind, name).then((u) => {
      if (alive) setUrl(u)
    })
    return () => {
      alive = false
    }
  }, [kind, name])

  if (url) {
    return (
      <img
        src={url}
        width={size}
        height={size}
        alt=""
        draggable={false}
        style={{ flexShrink: 0, display: 'block' }}
      />
    )
  }

  const cat = fallbackCat(kind, name)
  const color = FALLBACK_COLORS[cat] || FALLBACK_COLORS.def
  if (kind === 'dir') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" style={{ flexShrink: 0 }} aria-hidden>
        <path
          d="M2.5 7.2c0-1.1.9-2 2-2h5.1c.5 0 1 .2 1.4.6l1.2 1.2h7.3c1.1 0 2 .9 2 2v9.2c0 1.1-.9 2-2 2h-15c-1.1 0-2-.9-2-2V7.2z"
          fill={color}
        />
      </svg>
    )
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ flexShrink: 0 }} aria-hidden>
      <path
        d="M6 3.5h8.2L19 8.2V20a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 20V5A1.5 1.5 0 0 1 6 3.5z"
        fill="#F8FAFC"
        stroke={color}
        strokeWidth="1.2"
      />
      <path d="M14.2 3.5V8.2H19" fill={color} opacity="0.35" />
    </svg>
  )
}
