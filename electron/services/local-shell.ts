import { BrowserWindow } from 'electron'
import { randomUUID } from 'crypto'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { win32 } from 'path'
import { log } from './logger'
import { appendSessionLog, stopSessionLog } from './session-log'

type Pty = {
  write: (data: string) => void
  resize: (cols: number, rows: number) => void
  kill: () => void
  onData: (cb: (data: string) => void) => void
  onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => void
}

const sessions = new Map<string, { pty: Pty; cwd: string }>()

function emit(sessionId: string, kind: 'data' | 'error', data: string) {
  appendSessionLog(sessionId, data)
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('ssh-output', { session_id: sessionId, kind, data })
  }
}

function emitClosed(sessionId: string) {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('ssh-closed', { session_id: sessionId })
  }
}

export interface LocalShellSpec {
  file: string
  args: string[]
}

/**
 * 选择本地 Shell：
 * - macOS/Linux：优先 $SHELL（必须是存在且可执行的绝对路径），否则按平台回退；
 * - Windows：优先系统绝对路径的 PowerShell，其次 pwsh、cmd，最后回退 PATH 程序名。
 * 纯函数便于单测注入平台/环境/存在性检查。
 */
export function resolveLocalShell(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (candidate: string) => boolean = existsSync
): LocalShellSpec {
  if (platform === 'win32') {
    const candidates: string[] = []
    const sysRoot = env.SystemRoot || env.windir || env.SYSTEMROOT
    if (sysRoot) {
      candidates.push(win32.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'))
      candidates.push(win32.join(sysRoot, 'System32', 'cmd.exe'))
    }
    const programFiles = env.ProgramFiles || env.PROGRAMFILES
    if (programFiles) candidates.push(win32.join(programFiles, 'PowerShell', '7', 'pwsh.exe'))
    const pathValue = env.PATH || env.Path || env.path || ''
    const dirs = pathValue
      .split(';')
      .map((d) => d.trim().replace(/^"|"$/g, ''))
      .filter(Boolean)
    for (const name of ['powershell.exe', 'pwsh.exe', 'cmd.exe']) {
      for (const dir of dirs) candidates.push(win32.join(dir, name))
    }
    for (const candidate of candidates) {
      if (!exists(candidate)) continue
      const isCmd = /(?:^|[\\/])cmd\.exe$/i.test(candidate)
      return { file: candidate, args: isCmd ? [] : ['-NoLogo'] }
    }
    return { file: 'powershell.exe', args: ['-NoLogo'] }
  }

  const fromEnv = typeof env.SHELL === 'string' ? env.SHELL.trim() : ''
  if (fromEnv.startsWith('/') && exists(fromEnv)) {
    return { file: fromEnv, args: ['-l'] }
  }
  const fallbacks =
    platform === 'darwin' ? ['/bin/zsh', '/bin/bash', '/bin/sh'] : ['/bin/bash', '/bin/sh']
  const found = fallbacks.find((candidate) => exists(candidate))
  return { file: found || fallbacks[fallbacks.length - 1], args: ['-l'] }
}

function defaultShell(): LocalShellSpec {
  return resolveLocalShell()
}

export async function localShellConnect(cwd?: string, cols = 80, rows = 24): Promise<string> {
  // require so native pty.node is not rewritten by the bundler
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pty = require('node-pty') as typeof import('node-pty')
  const sessionId = randomUUID()
  const { file, args } = defaultShell()
  const startCwd = cwd || homedir()
  const term = pty.spawn(file, args, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd: startCwd,
    env: {
      ...process.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor'
    }
  }) as unknown as Pty

  sessions.set(sessionId, { pty: term, cwd: startCwd || '' })
  log('local shell start', sessionId, file, 'cwd', startCwd)

  term.onData((data) => emit(sessionId, 'data', data))
  term.onExit(() => {
    sessions.delete(sessionId)
    stopSessionLog(sessionId)
    emitClosed(sessionId)
    log('local shell exit', sessionId)
  })

  return sessionId
}

export function localShellWrite(sessionId: string, data: string): void {
  sessions.get(sessionId)?.pty.write(data)
}

export function localShellResize(sessionId: string, cols: number, rows: number): void {
  try {
    sessions.get(sessionId)?.pty.resize(cols, rows)
  } catch {
    /* ignore */
  }
}

export function localShellClose(sessionId: string): void {
  const s = sessions.get(sessionId)
  if (!s) return
  sessions.delete(sessionId)
  stopSessionLog(sessionId)
  try {
    s.pty.kill()
  } catch {
    /* ignore */
  }
  emitClosed(sessionId)
}

export function closeAllLocalShells(): void {
  for (const id of [...sessions.keys()]) localShellClose(id)
}
