import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { DEFAULT_SETTINGS, type AppSettings, type ThemeId } from '@/types'
import { mergeSettings } from '@/lib/settings-merge'
import { normalizeExtKey } from '@/lib/path'

interface SettingsState extends AppSettings {
  update: (partial: Partial<AppSettings>) => void
  updateTerminal: (partial: Partial<AppSettings['terminal']>) => void
  updateTransfers: (partial: Partial<AppSettings['transfers']>) => void
  setDefaultApp: (ext: string, path: string) => void
  removeDefaultApp: (ext: string) => void
  setFavoriteFolders: (folders: string[]) => void
  addFavoriteFolder: (path: string) => void
  removeFavoriteFolder: (path: string) => void
  resetAll: () => void
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      ...DEFAULT_SETTINGS,
      update: (partial) => set((s) => ({ ...s, ...partial })),
      updateTerminal: (partial) =>
        set((s) => ({ ...s, terminal: { ...s.terminal, ...partial } })),
      updateTransfers: (partial) =>
        set((s) => ({ ...s, transfers: { ...s.transfers, ...partial } })),
      setDefaultApp: (ext, path) =>
        set((s) => {
          const key = normalizeExtKey(ext)
          if (!key || !path) return s
          return { ...s, defaultApps: { ...s.defaultApps, [key]: path } }
        }),
      removeDefaultApp: (ext) =>
        set((s) => {
          const key = normalizeExtKey(ext)
          const next = { ...s.defaultApps }
          delete next[key]
          return { ...s, defaultApps: next }
        }),
      setFavoriteFolders: (folders: string[]) =>
        set((s) => ({ ...s, favoriteFolders: Array.isArray(folders) ? folders : [] })),
      addFavoriteFolder: (path: string) =>
        set((s) => {
          const trimmed = (path || '').trim()
          if (!trimmed) return s
          const list = Array.isArray(s.favoriteFolders) ? [...s.favoriteFolders] : []
          if (list.includes(trimmed)) return s
          list.push(trimmed)
          return { ...s, favoriteFolders: list }
        }),
      removeFavoriteFolder: (path: string) =>
        set((s) => {
          const list = Array.isArray(s.favoriteFolders) ? s.favoriteFolders : []
          return { ...s, favoriteFolders: list.filter((p) => p !== path) }
        }),
      resetAll: () =>
        set({
          theme: DEFAULT_SETTINGS.theme,
          terminal: { ...DEFAULT_SETTINGS.terminal },
          defaultApps: {},
          transfers: { ...DEFAULT_SETTINGS.transfers },
          favoriteFolders: [],
          hideDotFiles: DEFAULT_SETTINGS.hideDotFiles,
          quickCommands: [],
          viewMode: DEFAULT_SETTINGS.viewMode
        })
    }),
    {
      name: 'shelflux:settings',
      // 旧配置兼容：所有 v1.1 新字段在读取时补齐默认值（深合并 + 类型清洗）
      merge: (persisted, current) => ({
        ...current,
        ...mergeSettings(persisted)
      })
    }
  )
)

export type ResolvedTheme = Exclude<ThemeId, 'system'>

export function resolveThemeId(theme: ThemeId): ResolvedTheme {
  if (theme === 'system') {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'sand' : 'graphite'
  }
  return theme
}

export function applyTheme(theme: ThemeId) {
  const id = resolveThemeId(theme)
  document.documentElement.setAttribute('data-theme', id)
}

export const THEME_LIST: {
  id: ThemeId
  name: string
  bg: string
  fg: string
  accent: string
}[] = [
  { id: 'graphite', name: 'Graphite', bg: '#121418', fg: '#e8ecf4', accent: '#2563eb' },
  { id: 'midnight', name: 'Midnight', bg: '#070b14', fg: '#e0f2fe', accent: '#2563eb' },
  { id: 'sand', name: 'Sand', bg: '#f6f4ef', fg: '#1c1917', accent: '#2563eb' },
  { id: 'nord', name: 'Nord', bg: '#2e3440', fg: '#eceff4', accent: '#2563eb' },
  { id: 'system', name: '跟随系统', bg: '#3a3f4b', fg: '#e8ecf4', accent: '#2563eb' }
]
