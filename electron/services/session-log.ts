import { app, shell, BrowserWindow } from 'electron'
import { mkdirSync, existsSync, writeFileSync } from 'fs'
import { appendFile, open, readdir, rename, rm, stat, writeFile } from 'fs/promises'
import { join, resolve, sep, dirname, isAbsolute } from 'path'
import { homedir } from 'os'

/**
 * Per-session output logging. Keyed by shell sessionId so each terminal
 * session (future: each split pane) records independently.
 */
interface ActiveLog {
  filePath: string
  header: string
  size: number
  failed: boolean
  queue: Promise<void>
}

const active = new Map<string, ActiveLog>()
let maintenanceQueue: Promise<void> = Promise.resolve()

const MAX_LOG_BYTES = 5 * 1024 * 1024
const MAX_LOGS_PER_DIR = 10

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
  const header = `# Shelflux session log · ${host} · ${stamp}\n`
  writeFileSync(filePath, header, 'utf8')
  active.set(sessionId, {
    filePath,
    header,
    size: Buffer.byteLength(header, 'utf8'),
    failed: false,
    queue: Promise.resolve()
  })
  schedulePrune(dir)
  return { filePath }
}

function isShelfluxLogHeader(text: string): boolean {
  return text.startsWith('# Shelflux session log')
}

async function pruneLogDirectory(dir: string): Promise<void> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return
  }
  const protectedPaths = new Set([...active.values()].map((e) => resolve(e.filePath)))
  const candidates: { path: string; mtimeMs: number }[] = []
  for (const name of names) {
    if (!name.includes('.log')) continue
    const filePath = join(dir, name)
    if (protectedPaths.has(resolve(filePath))) continue
    try {
      const st = await stat(filePath)
      if (!st.isFile()) continue
      const handle = await open(filePath, 'r')
      const prefix = Buffer.alloc(32)
      let read = 0
      try {
        read = (await handle.read(prefix, 0, prefix.length, 0)).bytesRead
      } finally {
        await handle.close()
      }
      if (!isShelfluxLogHeader(prefix.subarray(0, read).toString('utf8'))) continue
      candidates.push({ path: filePath, mtimeMs: st.mtimeMs })
    } catch {
      // 文件在扫描期间被移除或无权限，忽略该项即可
    }
  }
  const historicalLimit = Math.max(0, MAX_LOGS_PER_DIR - protectedPaths.size)
  if (candidates.length <= historicalLimit) return
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || b.path.localeCompare(a.path))
  for (const old of candidates.slice(historicalLimit)) {
    try {
      await rm(old.path, { force: true })
    } catch {
      /* 保留失败不影响当前日志写入 */
    }
  }
}

function schedulePrune(dir: string): void {
  maintenanceQueue = maintenanceQueue.then(() => pruneLogDirectory(dir)).catch(() => {})
}

async function rotateLog(entry: ActiveLog): Promise<void> {
  let index = 1
  while (index < 10_000 && existsSync(`${entry.filePath}.${index}`)) index++
  const backup = `${entry.filePath}.${index}`
  await rename(entry.filePath, backup)
  try {
    await writeFile(entry.filePath, entry.header, { encoding: 'utf8', flag: 'wx' })
  } catch (err) {
    try {
      await rename(backup, entry.filePath)
    } catch {
      /* 回滚失败时保留备份，下次写入会报告原始错误 */
    }
    throw err
  }
  entry.size = Buffer.byteLength(entry.header, 'utf8')
  await pruneLogDirectory(dirname(entry.filePath))
}

async function appendBuffer(entry: ActiveLog, buffer: Buffer): Promise<void> {
  let offset = 0
  while (offset < buffer.length) {
    if (entry.size >= MAX_LOG_BYTES || (entry.size > 0 && buffer.length - offset > MAX_LOG_BYTES - entry.size)) {
      await rotateLog(entry)
    }
    const take = Math.min(buffer.length - offset, MAX_LOG_BYTES - entry.size)
    if (take <= 0) {
      await rotateLog(entry)
      continue
    }
    const slice = buffer.subarray(offset, offset + take)
    await appendFile(entry.filePath, slice)
    entry.size += slice.length
    offset += slice.length
  }
}

/** Called from shell/local-shell output paths; no-op when not recording. */
export function appendSessionLog(sessionId: string, data: string): void {
  const entry = active.get(sessionId)
  if (!entry || entry.failed) return
  const cleaned = stripAnsi(data)
  if (!cleaned) return
  const buffer = Buffer.from(cleaned, 'utf8')
  entry.queue = entry.queue
    .then(async () => {
      if (entry.failed) return
      try {
        await appendBuffer(entry, buffer)
      } catch (err) {
        // Stop writing (no retry storm) and surface the error once to the UI
        if (!entry.failed) {
          entry.failed = true
          emitLogError(sessionId, err instanceof Error ? err.message : String(err))
        }
      }
    })
    .catch(() => {})
}

export async function stopSessionLog(sessionId: string): Promise<void> {
  const entry = active.get(sessionId)
  if (!entry) return
  active.delete(sessionId)
  await entry.queue
  await maintenanceQueue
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

export function closeAllSessionLogs(): Promise<void> {
  const entries = [...active.values()]
  active.clear()
  maintenanceQueue = maintenanceQueue
    .then(() => Promise.all(entries.map((entry) => entry.queue)))
    .then(() => undefined)
    .catch(() => undefined)
  return maintenanceQueue
}
