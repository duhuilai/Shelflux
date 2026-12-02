import { BrowserWindow } from 'electron'
import { randomUUID } from 'crypto'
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

function defaultShell(): { file: string; args: string[] } {
  if (process.platform === 'win32') {
    return { file: 'powershell.exe', args: ['-NoLogo'] }
  }
  // macOS / Linux
  const shell = process.env.SHELL || '/bin/zsh'
  return { file: shell, args: ['-l'] }
}

export async function localShellConnect(cwd?: string, cols = 80, rows = 24): Promise<string> {
  // require so native pty.node is not rewritten by the bundler
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pty = require('node-pty') as typeof import('node-pty')
  const sessionId = randomUUID()
  const { file, args } = defaultShell()
  const startCwd = cwd || process.env.HOME || undefined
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
