import { app } from 'electron'
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import { netDiagnostics } from './launchd-bridge'
import { log } from './logger'
import { versionToDisplay } from './version'

function tail(path: string, lines: number): string {
  try {
    const buf = readFileSync(path, 'utf8')
    return buf.split('\n').slice(-lines).join('\n').trim()
  } catch {
    return ''
  }
}

function recentErrFiles(limit = 3): { name: string; text: string }[] {
  const dir = join(homedir(), '.shelflux')
  const out: { name: string; mtime: number; text: string }[] = []
  try {
    for (const n of readdirSync(dir)) {
      if (!n.endsWith('.err')) continue
      const p = join(dir, n)
      try {
        const st = statSync(p)
        if (st.size === 0) continue
        // 只取最近 15 分钟内有更新的，避免噪声
        if (Date.now() - st.mtimeMs > 15 * 60_000) continue
        out.push({ name: n, mtime: st.mtimeMs, text: tail(p, 20) })
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
  out.sort((a, b) => b.mtime - a.mtime)
  return out.slice(0, limit).map(({ name, text }) => ({ name, text }))
}

/**
 * 收集一次连接故障的诊断信息（纯文本，供用户复制给支持人员）：
 * 应用信息、网络探测（应用内/launchd）、最近日志尾部、最近隧道的 stderr。
 */
export async function appDiagnostics(host: string, port = 22, errText = ''): Promise<string> {
  const safeHost = String(host || '').slice(0, 200)
  const safePort = Number.isFinite(port) && port > 0 ? Math.floor(port) : 22
  const parts: string[] = []
  parts.push('===== Shelflux 诊断 =====')
  parts.push(`时间: ${new Date().toISOString()}`)
  parts.push(`应用版本: ${versionToDisplay(app.getVersion())}  平台: ${process.platform} ${process.arch}`)
  parts.push(`目标: ${safeHost}:${safePort}`)
  if (errText) parts.push(`界面错误: ${String(errText).slice(0, 500)}`)
  parts.push('')
  parts.push('----- 网络探测 -----')
  try {
    parts.push(await netDiagnostics(safeHost, safePort))
  } catch (err) {
    parts.push(`诊断执行失败: ${err instanceof Error ? err.message : String(err)}`)
  }
  parts.push('')
  parts.push('----- 最近日志（末 80 行）-----')
  try {
    const logPath = join(app.getPath('userData'), 'logs', 'shelflux.log')
    parts.push(existsSync(logPath) ? tail(logPath, 80) : '(无日志)')
  } catch {
    parts.push('(日志读取失败)')
  }
  const errs = recentErrFiles(3)
  if (errs.length) {
    parts.push('')
    parts.push('----- 最近隧道/中继错误 -----')
    for (const e of errs) {
      parts.push(`[${e.name}]`)
      parts.push(e.text)
    }
  }
  log('diagnostics generated for', safeHost, safePort)
  return parts.join('\n')
}

export function readRecentLogs(lines = 500): string {
  const n = Math.min(2000, Math.max(50, Math.floor(lines)))
  try {
    const logPath = join(app.getPath('userData'), 'logs', 'shelflux.log')
    if (!existsSync(logPath)) return ''
    return readFileSync(logPath, 'utf8').split('\n').slice(-n).join('\n')
  } catch {
    return ''
  }
}

export async function openAppLogDir(): Promise<void> {
  const { shell } = await import('electron')
  const dir = join(app.getPath('userData'), 'logs')
  await shell.openPath(dir)
}
