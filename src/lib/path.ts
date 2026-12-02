export function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
}

export function joinPath(dir: string, name: string): string {
  const d = dir.replace(/\\/g, '/')
  if (!d || d === '/') return `/${name}`.replace(/\/+/g, '/')
  return `${d.replace(/\/+$/, '')}/${name}`
}

export function parentPath(p: string): string {
  const n = normalizePath(p)
  if (n === '/' || /^[A-Za-z]:$/.test(n)) return n === '/' ? '/' : n + '\\'
  const idx = n.lastIndexOf('/')
  if (idx <= 0) return '/'
  // Windows drive
  if (/^[A-Za-z]:/.test(n) && idx === 2) return n.slice(0, 3).replace('/', '\\')
  return n.slice(0, idx) || '/'
}

export function basename(p: string): string {
  const n = p.replace(/\\/g, '/').replace(/\/+$/, '')
  if (n === '/') return '/'
  const i = n.lastIndexOf('/')
  return i < 0 ? n : n.slice(i + 1)
}

export function extname(name: string): string {
  const b = basename(name)
  const i = b.lastIndexOf('.')
  if (i <= 0) return ''
  return b.slice(i + 1).toLowerCase()
}

/**
 * 扩展名键归一化：小写并统一带前导点（`.js`）。
 * 「打开方式」默认应用与系统关联应用列表都用它做键，避免 `js` / `.js` 两套写法互查不到。
 */
export function normalizeExtKey(ext: string): string {
  const t = (ext || '').trim().toLowerCase()
  if (!t) return ''
  const key = t.startsWith('.') ? t : `.${t}`
  return key.length > 1 ? key : ''
}

export function formatBytes(n: number): string {
  if (n === undefined || n === null || n < 0) return '—'
  if (n === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

export function formatDateTime(unix?: number): string {
  if (!unix) return '—'
  const d = new Date(unix * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 窄面板用：同年省略年份，跨年省略时分，避免时间列被截断 */
export function formatDateCompact(unix?: number): string {
  if (!unix) return '—'
  const d = new Date(unix * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  const md = `${p(d.getMonth() + 1)}-${p(d.getDate())}`
  if (d.getFullYear() === new Date().getFullYear()) return `${md} ${p(d.getHours())}:${p(d.getMinutes())}`
  return `${d.getFullYear()}-${md}`
}

/** 剩余时间：按当前瞬时速度估算，格式 h:mm:ss / m:ss；不可估算时返回空串 */
export function formatEta(transferred: number, total: number, speed: number): string {
  if (!Number.isFinite(speed) || speed <= 0 || !Number.isFinite(total) || total <= transferred) return ''
  const sec = Math.max(1, Math.ceil((total - transferred) / speed))
  const p = (n: number) => String(n).padStart(2, '0')
  if (sec < 3600) return `${Math.floor(sec / 60)}:${p(sec % 60)}`
  return `${Math.floor(sec / 3600)}:${p(Math.floor((sec % 3600) / 60))}:${p(sec % 60)}`
}

export function formatMode(mode?: number): string {
  if (mode === undefined || mode === null) return '—'
  return (mode & 0o7777).toString(8).padStart(3, '0')
}

export function pathSegments(path: string): { label: string; path: string }[] {
  const raw = path
  const isWin = /^[A-Za-z]:[\\/]/.test(raw) || raw.includes('\\')
  const isUnc = raw.startsWith('\\\\') || raw.startsWith('//')
  const sepNorm = raw.replace(/\\/g, '/')

  if (isUnc) {
    const parts = sepNorm.replace(/^\/+/, '').split('/').filter(Boolean)
    const segs: { label: string; path: string }[] = []
    let acc = `//${parts[0] || ''}`
    segs.push({ label: acc, path: acc })
    for (let i = 1; i < parts.length; i++) {
      acc = `${acc}/${parts[i]}`
      segs.push({ label: parts[i], path: acc })
    }
    return segs
  }

  if (isWin) {
    const parts = sepNorm.split('/').filter(Boolean)
    if (!parts.length) return [{ label: raw, path: raw }]
    const drive = parts[0].endsWith(':') ? parts[0] + '\\' : parts[0]
    const segs: { label: string; path: string }[] = [{ label: drive, path: parts[0] + '/' }]
    let acc = parts[0]
    for (let i = 1; i < parts.length; i++) {
      acc = `${acc}/${parts[i]}`
      segs.push({ label: parts[i], path: acc })
    }
    return segs
  }

  const parts = sepNorm.split('/').filter(Boolean)
  const segs: { label: string; path: string }[] = [{ label: '/', path: '/' }]
  let acc = ''
  for (const p of parts) {
    acc = acc === '' ? `/${p}` : `${acc}/${p}`
    segs.push({ label: p, path: acc })
  }
  return segs
}

export function typeLabel(kind: string, name: string): string {
  if (kind === 'dir') return '文件夹'
  if (kind === 'symlink') return '链接'
  const ext = extname(name)
  return ext ? ext.toUpperCase() : '—'
}

export function uniqueCopyName(existing: string[], baseName: string): string {
  const isDirLike = !baseName.includes('.')
  const dot = isDirLike ? -1 : baseName.lastIndexOf('.')
  const stem = dot > 0 ? baseName.slice(0, dot) : baseName
  const ext = dot > 0 ? baseName.slice(dot) : ''
  let candidate = `${stem} 副本${ext}`
  let i = 2
  while (existing.includes(candidate)) {
    candidate = `${stem} 副本 ${i}${ext}`
    i++
  }
  return candidate
}
