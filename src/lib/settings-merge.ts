import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type QuickCommand,
  type TerminalSettings,
  type ThemeId
} from '@/types'
import { sanitizeHighlightRules } from '@/lib/highlight-rules'
import { normalizeExtKey } from '@/lib/path'

const THEME_IDS: ThemeId[] = ['graphite', 'midnight', 'sand', 'nord', 'system']
const VIEW_MODES = ['list', 'grid', 'details'] as const

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** Recursively merge persisted plain objects over defaults; arrays replace. */
function deepMerge<T>(defaults: T, persisted: unknown): T {
  if (!isPlainObject(persisted)) return defaults
  const out: Record<string, unknown> = { ...(defaults as Record<string, unknown>) }
  for (const key of Object.keys(persisted)) {
    const dv = out[key]
    const pv = persisted[key]
    if (pv === undefined) continue
    if (isPlainObject(dv)) {
      out[key] = deepMerge(dv, pv)
    } else if (dv === undefined) {
      // Optional field absent from defaults (e.g. logDirectory / colorScheme):
      // accept primitives and plain containers as-is.
      if (pv === null || ['string', 'number', 'boolean'].includes(typeof pv)) out[key] = pv
      else if (Array.isArray(pv) || isPlainObject(pv)) out[key] = pv
    } else if (Array.isArray(dv)) {
      if (Array.isArray(pv)) out[key] = pv
    } else if (pv === null || typeof pv === typeof dv) {
      out[key] = pv
    }
    // type mismatch (e.g. string where number expected) → keep default
  }
  return out as T
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function sanitizeTerminal(t: TerminalSettings): TerminalSettings {
  return {
    ...t,
    // 旧版本把深色前景 #e6e8ef 写成默认值，导致浅色主题浅底浅字；视为未自定义
    foreground:
      typeof t.foreground !== 'string' || t.foreground === '#e6e8ef' ? '' : t.foreground,
    fontSize: clampInt(t.fontSize, 8, 40, DEFAULT_SETTINGS.terminal.fontSize),
    scrollback: clampInt(t.scrollback, 0, 1_000_000, DEFAULT_SETTINGS.terminal.scrollback),
    keepaliveInterval: clampInt(
      t.keepaliveInterval,
      0,
      3600,
      DEFAULT_SETTINGS.terminal.keepaliveInterval
    ),
    keepaliveCount: clampInt(t.keepaliveCount, 0, 100, DEFAULT_SETTINGS.terminal.keepaliveCount),
    cursorStyle: ['block', 'underline', 'bar'].includes(t.cursorStyle) ? t.cursorStyle : 'bar',
    autoReconnect: !!t.autoReconnect,
    autoLog: !!t.autoLog,
    colorScheme: typeof t.colorScheme === 'string' && t.colorScheme ? t.colorScheme : undefined,
    logDirectory:
      typeof t.logDirectory === 'string' && t.logDirectory.trim() ? t.logDirectory : undefined,
    highlightEnabled: t.highlightEnabled !== false,
    highlightRules: sanitizeHighlightRules(t.highlightRules)
  }
}

/** 旧版本把扩展名存成 `js`，这里统一迁移为 `.js`，避免默认应用失联 */
export function sanitizeDefaultApps(v: unknown): Record<string, string> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const out: Record<string, string> = {}
  for (const [rawKey, rawPath] of Object.entries(v as Record<string, unknown>)) {
    const key = normalizeExtKey(rawKey)
    if (!key || typeof rawPath !== 'string' || !rawPath) continue
    out[key] = rawPath
  }
  return out
}

function sanitizeQuickCommands(v: unknown): QuickCommand[] {
  if (!Array.isArray(v)) return []
  const out: QuickCommand[] = []
  const seen = new Set<string>()
  for (const item of v) {
    if (!isPlainObject(item)) continue
    const { id, name, content } = item
    if (typeof id !== 'string' || !id || seen.has(id)) continue
    if (typeof name !== 'string' || typeof content !== 'string') continue
    seen.add(id)
    out.push({ id, name, content, appendNewline: item.appendNewline !== false })
  }
  return out
}

/**
 * Merge a persisted (possibly legacy / partial / corrupted) settings blob over
 * DEFAULT_SETTINGS. Every v1.1 field gets a default; existing user values win.
 * Pure — safe to unit test without window/zustand.
 */
export function mergeSettings(persisted: unknown): AppSettings {
  const p = isPlainObject(persisted) ? persisted : {}
  const merged = deepMerge(DEFAULT_SETTINGS, p)

  // Migrate legacy theme ids
  let theme = merged.theme
  const legacy = p.theme as string | undefined
  if (legacy === 'dark') theme = 'graphite'
  if (legacy === 'light' || legacy === 'solarized') theme = 'sand'
  if (!THEME_IDS.includes(theme)) theme = DEFAULT_SETTINGS.theme

  return {
    ...merged,
    theme,
    terminal: sanitizeTerminal(merged.terminal),
    transfers: {
      ...merged.transfers,
      concurrency: clampInt(merged.transfers.concurrency, 1, 10, 3),
      speedLimitKBs: clampInt(merged.transfers.speedLimitKBs, 0, 1_000_000, 0)
    },
    defaultApps: sanitizeDefaultApps(p.defaultApps),
    favoriteFolders: Array.isArray(p.favoriteFolders)
      ? p.favoriteFolders.filter((x): x is string => typeof x === 'string')
      : [],
    quickCommands: sanitizeQuickCommands(p.quickCommands),
    viewMode: VIEW_MODES.includes(merged.viewMode as (typeof VIEW_MODES)[number])
      ? merged.viewMode
      : DEFAULT_SETTINGS.viewMode
  }
}
