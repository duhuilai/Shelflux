import { useMemo } from 'react'
import { useSettingsStore } from '@/stores/settings-store'
import { useAppStore } from '@/stores/ui-store'
import { basename } from '@/lib/path'

function shortLabel(path: string): string {
  const n = basename(path)
  if (!n || n === '/') return '根目录'
  if (n === 'Desktop' || n === '桌面') return '桌面'
  if (n === 'Documents' || n === '文稿' || n === '文档') return '文稿'
  if (n === 'Downloads' || n === '下载') return '下载'
  if (n.startsWith('Users') || n.startsWith('home')) return '主目录'
  return n
}

/** Quick-access folders above the local file list */
export function FavoritesBar({
  currentPath,
  onOpen,
  builtins
}: {
  currentPath: string
  onOpen: (path: string) => void
  builtins: string[]
}) {
  const custom = useSettingsStore((s) => s.favoriteFolders)
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen)

  const chips = useMemo(() => {
    const seen = new Set<string>()
    const list: { path: string; label: string; kind: 'builtin' | 'custom' }[] = []
    for (const p of builtins) {
      if (!p || seen.has(p)) continue
      seen.add(p)
      list.push({ path: p, label: shortLabel(p), kind: 'builtin' })
    }
    for (const p of custom) {
      if (!p || seen.has(p)) continue
      seen.add(p)
      list.push({ path: p, label: shortLabel(p), kind: 'custom' })
    }
    return list
  }, [builtins, custom])

  if (!chips.length) return null

  return (
    <div
      className="favorites-bar"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '6px 8px',
        borderBottom: '1px solid var(--line)',
        overflowX: 'auto',
        flexShrink: 0,
        background: 'var(--surface)'
      }}
    >
      <span
        style={{
          fontSize: 'var(--fs-xs)',
          color: 'var(--text-3)',
          fontWeight: 600,
          flexShrink: 0,
          marginRight: 2
        }}
      >
        常用
      </span>
      {chips.map((c) => {
        const active = currentPath && c.path.replace(/\/+$/, '') === currentPath.replace(/\/+$/, '')
        return (
          <button
            key={c.path}
            className="fav-chip"
            title={c.path}
            onClick={() => onOpen(c.path)}
            data-active={active ? '1' : undefined}
            style={{
              flexShrink: 0,
              height: 24,
              padding: '0 10px',
              borderRadius: 99,
              fontSize: 'var(--fs-sm)',
              fontWeight: 550,
              border: active ? '1px solid var(--accent)' : '1px solid var(--line)',
              background: active ? 'var(--accent-soft)' : 'var(--surface-2)',
              color: active ? 'var(--accent)' : 'var(--text-2)',
              whiteSpace: 'nowrap'
            }}
          >
            {c.label}
          </button>
        )
      })}
      <button
        className="btn ghost sm"
        style={{ flexShrink: 0, marginLeft: 'auto' }}
        title="在设置中管理常用文件夹"
        onClick={() => setSettingsOpen(true)}
      >
        ⚙
      </button>
    </div>
  )
}
