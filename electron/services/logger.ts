import { appendFileSync, mkdirSync, existsSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'

let logFile: string | null = null

function ensureLog(): string {
  if (logFile) return logFile
  const dir = join(app.getPath('userData'), 'logs')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  logFile = join(dir, 'shelflux.log')
  return logFile
}

export function log(...args: unknown[]): void {
  try {
    const line = `[${new Date().toISOString()}] ${args
      .map((a) => (typeof a === 'string' ? a : a instanceof Error ? `${a.message}\n${a.stack}` : JSON.stringify(a)))
      .join(' ')}\n`
    appendFileSync(ensureLog(), line)
  } catch {
    /* ignore */
  }
}
