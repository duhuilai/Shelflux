import { useId } from 'react'

/** Shelflux brand mark — matches build/icon.png (blue gradient tile + white path glyph) */
export function LogoMark({ size = 34, radius }: { size?: number; radius?: number }) {
  const id = useId().replace(/:/g, '')
  const r = radius ?? Math.round(size * 0.22)
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden style={{ display: 'block', flexShrink: 0 }}>
      <defs>
        <linearGradient id={`logo-bg-${id}`} x1="8%" y1="0%" x2="92%" y2="100%">
          <stop offset="0%" stopColor="#1e3a8a" />
          <stop offset="42%" stopColor="#3b82f6" />
          <stop offset="78%" stopColor="#4f46e5" />
          <stop offset="100%" stopColor="#7c3aed" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="64" height="64" rx={r} fill={`url(#logo-bg-${id})`} />
      {/* chevron */}
      <path
        d="M20 18 L34 32 L20 46"
        fill="none"
        stroke="#ffffff"
        strokeWidth="5.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* flowing paths — upper / middle / lower routes */}
      <path
        d="M32 17 C42 17, 40 25.5, 54 25.5"
        fill="none"
        stroke="#ffffff"
        strokeWidth="4.8"
        strokeLinecap="round"
      />
      <path
        d="M32 32 H56"
        fill="none"
        stroke="#ffffff"
        strokeWidth="4.8"
        strokeLinecap="round"
      />
      <path
        d="M32 47 C42 47, 40 38.5, 54 38.5"
        fill="none"
        stroke="#ffffff"
        strokeWidth="4.8"
        strokeLinecap="round"
      />
    </svg>
  )
}
