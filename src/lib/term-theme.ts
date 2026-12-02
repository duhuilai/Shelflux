/** Full xterm ANSI palettes — richer than a single fg/bg pair */

export type TermPalette = {
  background?: string
  foreground: string
  cursor: string
  cursorAccent?: string
  selectionBackground?: string
  black: string
  red: string
  green: string
  yellow: string
  blue: string
  magenta: string
  cyan: string
  white: string
  brightBlack: string
  brightRed: string
  brightGreen: string
  brightYellow: string
  brightBlue: string
  brightMagenta: string
  brightCyan: string
  brightWhite: string
}

/** Dark terminal (graphite / midnight / nord chrome) */
export const DARK_TERM: Omit<TermPalette, 'foreground' | 'cursor'> = {
  black: '#0d1117',
  red: '#ff6b7a',
  green: '#5ce8a0',
  yellow: '#f0c674',
  blue: '#6eb0ff',
  magenta: '#c9a0ff',
  cyan: '#5fd7e8',
  white: '#e6edf3',
  brightBlack: '#7d8590',
  brightRed: '#ff9aa6',
  brightGreen: '#8dffbd',
  brightYellow: '#ffe08a',
  brightBlue: '#9ecbff',
  brightMagenta: '#d7bbff',
  brightCyan: '#9aebf7',
  brightWhite: '#ffffff',
  selectionBackground: 'rgba(96, 165, 250, 0.35)',
  cursorAccent: '#0d1117'
}

/** Light terminal (sand chrome) */
export const LIGHT_TERM: Omit<TermPalette, 'foreground' | 'cursor'> = {
  black: '#2c2c2c',
  red: '#cc241d',
  green: '#3f8f3a',
  yellow: '#a87000',
  blue: '#2b6cb0',
  magenta: '#8e44ad',
  cyan: '#0e7490',
  white: '#f5f5f5',
  brightBlack: '#6b7280',
  brightRed: '#e05a5a',
  brightGreen: '#4caf50',
  brightYellow: '#d4a017',
  brightBlue: '#4a90d9',
  brightMagenta: '#a56bd6',
  brightCyan: '#18a8b8',
  brightWhite: '#ffffff',
  selectionBackground: 'rgba(43, 108, 176, 0.25)',
  cursorAccent: '#ffffff'
}

/**
 * 预设配色方案（ANSI 16 色整组替换；前景/光标仍走用户设置）。
 * id 持久化在 settings.terminal.colorScheme，undefined = 跟随主题默认。
 */
export interface TermScheme {
  id: string
  name: string
  /** 预设自带的默认前景/光标建议色（用户未覆盖时的观感参考） */
  dark: boolean
  palette: Omit<TermPalette, 'foreground' | 'cursor'>
}

export const TERM_SCHEMES: TermScheme[] = [
  {
    id: 'ansi16',
    name: 'ANSI 16 标准',
    dark: true,
    palette: {
      black: '#000000',
      red: '#cd0000',
      green: '#00cd00',
      yellow: '#cdcd00',
      blue: '#0000ee',
      magenta: '#cd00cd',
      cyan: '#00cdcd',
      white: '#e5e5e5',
      brightBlack: '#7f7f7f',
      brightRed: '#ff0000',
      brightGreen: '#00ff00',
      brightYellow: '#ffff00',
      brightBlue: '#5c5cff',
      brightMagenta: '#ff00ff',
      brightCyan: '#00ffff',
      brightWhite: '#ffffff',
      selectionBackground: 'rgba(127, 127, 127, 0.35)',
      cursorAccent: '#0d1117'
    }
  },
  {
    id: 'nord',
    name: 'Nord',
    dark: true,
    palette: {
      black: '#3b4252',
      red: '#bf616a',
      green: '#a3be8c',
      yellow: '#ebcb8b',
      blue: '#81a1c1',
      magenta: '#b48ead',
      cyan: '#88c0d0',
      white: '#e5e9f0',
      brightBlack: '#4c566a',
      brightRed: '#bf616a',
      brightGreen: '#a3be8c',
      brightYellow: '#ebcb8b',
      brightBlue: '#81a1c1',
      brightMagenta: '#b48ead',
      brightCyan: '#8fbcbb',
      brightWhite: '#eceff4',
      selectionBackground: 'rgba(136, 192, 208, 0.3)',
      cursorAccent: '#2e3440'
    }
  },
  {
    id: 'solarized',
    name: 'Solarized',
    dark: true,
    palette: {
      black: '#073642',
      red: '#dc322f',
      green: '#859900',
      yellow: '#b58900',
      blue: '#268bd2',
      magenta: '#d33682',
      cyan: '#2aa198',
      white: '#eee8d5',
      brightBlack: '#002b36',
      brightRed: '#cb4b16',
      brightGreen: '#586e75',
      brightYellow: '#657b83',
      brightBlue: '#839496',
      brightMagenta: '#6c71c4',
      brightCyan: '#93a1a1',
      brightWhite: '#fdf6e3',
      selectionBackground: 'rgba(38, 139, 210, 0.3)',
      cursorAccent: '#002b36'
    }
  },
  {
    id: 'dracula',
    name: 'Dracula',
    dark: true,
    palette: {
      black: '#21222c',
      red: '#ff5555',
      green: '#50fa7b',
      yellow: '#f1fa8c',
      blue: '#bd93f9',
      magenta: '#ff79c6',
      cyan: '#8be9fd',
      white: '#f8f8f2',
      brightBlack: '#6272a4',
      brightRed: '#ff6e6e',
      brightGreen: '#69ff94',
      brightYellow: '#ffffa5',
      brightBlue: '#d6acff',
      brightMagenta: '#ff92df',
      brightCyan: '#a4ffff',
      brightWhite: '#ffffff',
      selectionBackground: 'rgba(68, 71, 90, 0.6)',
      cursorAccent: '#21222c'
    }
  },
  {
    id: 'gruvbox',
    name: 'Gruvbox',
    dark: true,
    palette: {
      black: '#282828',
      red: '#cc241d',
      green: '#98971a',
      yellow: '#d79921',
      blue: '#458588',
      magenta: '#b16286',
      cyan: '#689d6a',
      white: '#a89984',
      brightBlack: '#928374',
      brightRed: '#fb4934',
      brightGreen: '#b8bb26',
      brightYellow: '#fabd2f',
      brightBlue: '#83a598',
      brightMagenta: '#d3869b',
      brightCyan: '#8ec07c',
      brightWhite: '#ebdbb2',
      selectionBackground: 'rgba(180, 170, 140, 0.3)',
      cursorAccent: '#282828'
    }
  }
]

/** id → 预设；未知 id 回退 undefined（跟随主题） */
export function findTermScheme(id?: string): TermScheme | undefined {
  if (!id) return undefined
  return TERM_SCHEMES.find((s) => s.id === id)
}

export function buildTermTheme(opts: {
  dark: boolean
  foreground?: string
  cursorColor?: string
  background?: string
  /** 预设 ANSI 16 方案；未设置 = 跟随主题的 DARK/LIGHT 基础盘 */
  colorScheme?: string
}): Required<Pick<TermPalette, 'foreground' | 'cursor'>> & Partial<TermPalette> {
  const scheme = findTermScheme(opts.colorScheme)
  const base = scheme ? scheme.palette : opts.dark ? DARK_TERM : LIGHT_TERM
  return {
    ...base,
    foreground: opts.foreground || (opts.dark ? '#e6edf3' : '#24292f'),
    cursor: opts.cursorColor || (opts.dark ? '#5fd7e8' : '#0e7490'),
    background: opts.background && opts.background !== 'transparent' ? opts.background : undefined
  }
}
