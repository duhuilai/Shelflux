import { app, shell, BrowserWindow } from 'electron'
import { appendFileSync, mkdirSync, existsSync, writeFileSync } from 'fs'
import { join, resolve, sep, dirname, isAbsolute } from 'path'
import { homedir } from 'os'

/**
 * Per-session output logging. Keyed by shell sessionId so each terminal
 * session (future: each split pane) records independently.
 */
interface ActiveLog {
  filePath: string
  failed: boolean
}

const active = new Map<string, ActiveLog>()

export function defaultLogDir(): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Logs', 'Shelflux')
  return join(app.getPath('userData'), 'session-logs')
}

/** Host names go into file names — strip anything that could escape the dir. */
export function sanitizeLogHost(host: string): string {
  const cleaned = String(host || '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[._-]+/, '')
    .slice(0, 64)
  return cleaned || 'session'
}

export function buildLogFileName(host: string, now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  const ts = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
  return `${sanitizeLogHost(host)}_${ts}.log`
}

/**
 * Resolve the user-configured log directory. Must be absolute; `~` expands to
 * the home dir; `..` segments are normalized away. The final log file path is
 * additionally checked to stay inside this directory (see startSessionLog).
 */
export function resolveLogDir(dir?: string): string {
  let d = (dir || '').trim()
  if (!d) d = defaultLogDir()
  if (d === '~') d = homedir()
  else if (d.startsWith('~/')) d = join(homedir(), d.slice(2))
  if (d.includes('\0')) throw new Error('日志目录包含非法字符')
  if (!isAbsolute(d)) throw new Error('日志目录必须是绝对路径')
  return resolve(d)
}

/** Strip ANSI escape sequences (CSI / OSC / charset) for readable plain-text logs. */
export function stripAnsi(data: string): string {
  return data
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    // nF 序列（如 ESC ( B 字符集切换）：中间字节 0x20-0x2F + 终止字节
    .replace(/\x1b[ -/]+[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
}

function emitLogError(sessionId: string, message: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('session-log-error', { session_id: sessionId, message })
  }
}

export function startSessionLog(
  sessionId: string,
  host: string,
  logDirectory?: string
): { filePath: string } {
  if (!sessionId) throw new Error('缺少会话 ID')
  const dir = resolveLogDir(logDirectory)
  mkdirSync(dir, { recursive: true })

  // Collision-safe file name; containment check against the resolved dir
  const base = buildLogFileName(host)
  let filePath = join(dir, base)
  for (let i = 2; existsSync(filePath) && i < 1000; i++) {
    filePath = join(dir, base.replace(/\.log$/, `-${i}.log`))
  }
  if (!filePath.startsWith(dir + sep)) {
    throw new Error('日志路径越界，已拒绝写入')
  }

  const stamp = new Date().toISOString()
  writeFileSync(filePath, `# Shelflux session log · ${host} · ${stamp}\n`, 'utf8')
  active.set(sessionId, { filePath, failed: false })
  return { filePath }
}

/** Called from shell/local-shell output paths; no-op when not recording. */
export function appendSessionLog(sessionId: string, data: string): void {
  const entry = active.get(sessionId)
  if (!entry || entry.failed) return
  try {
    appendFileSync(entry.filePath, stripAnsi(data))
  } catch (err) {
    // Stop writing (no retry storm) and surface the error once to the UI
    entry.failed = true
    emitLogError(sessionId, err instanceof Error ? err.message : String(err))
  }
}

export function stopSessionLog(sessionId: string): void {
  active.delete(sessionId)
}

export function getSessionLog(sessionId: string): { filePath: string } | null {
  const entry = active.get(sessionId)
  return entry ? { filePath: entry.filePath } : null
}

/**
 * Open the log directory in the system file manager. Only directories that
 * belong to an active recording (or the default dir) can be opened — the
 * renderer never supplies a free-form path here.
 */
export async function openSessionLogDir(sessionId?: string): Promise<void> {
  let dir = defaultLogDir()
  if (sessionId) {
    const entry = active.get(sessionId)
    if (entry) dir = dirname(entry.filePath)
  }
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  await shell.openPath(dir)
}

export function closeAllSessionLogs(): void {
  active.clear()
}