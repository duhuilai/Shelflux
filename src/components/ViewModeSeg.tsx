import type { ViewMode } from '@/types'

const MODES: { key: ViewMode; label: string; title: string; svg: React.ReactNode }[] = [
  {
    key: 'list',
    label: '列表',
    title: '列表视图（隐藏类型/权限列）',
    svg: (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
        <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
      </svg>
    )
  },
  {
    key: 'grid',
    label: '图标网格',
    title: '图标网格视图',
    svg: (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
        <rect x="2.3" y="2.3" width="4.6" height="4.6" rx="1" />
        <rect x="9.1" y="2.3" width="4.6" height="4.6" rx="1" />
        <rect x="2.3" y="9.1" width="4.6" height="4.6" rx="1" />
        <rect x="9.1" y="9.1" width="4.6" height="4.6" rx="1" />
      </svg>
    )
  },
  {
    key: 'details',
    label: '详细列',
    title: '详细列视图（名称/大小/时间/类型/权限）',
    svg: (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
        <path d="M6 3.5h7.5M6 8h7.5M6 12.5h7.5" />
        <path d="M2.4 3.5h1.6M2.4 8h1.6M2.4 12.5h1.6" strokeWidth="2.2" />
      </svg>
    )
  }
]

/** §2.8 视图 seg：≡ 列表 / ⊞ 图标网格 / ≣ 详细列（作用于双栏两侧，持久化到 settings） */
export function ViewModeSeg({
  value,
  onChange
}: {
  value: ViewMode
  onChange: (m: ViewMode) => void
}) {
  return (
    <div
      role="group"
      aria-label="文件视图模式"
      style={{
        display: 'inline-flex',
        gap: 2,
        padding: 2,
        background: 'var(--surface-2)',
        borderRadius: 8
      }}
    >
      {MODES.map((m) => {
        const active = value === m.key
        return (
          <button
            key={m.key}
            className="icon-btn sm"
            aria-pressed={active}
            title={m.title}
            onClick={() => onChange(m.key)}
            style={{
              width: 24,
              height: 24,
              color: active ? 'var(--accent)' : 'var(--text-3)',
              background: active ? 'var(--elevated)' : undefined
            }}
          >
            {m.svg}
          </button>
        )
      })}
    </div>
  )
}
