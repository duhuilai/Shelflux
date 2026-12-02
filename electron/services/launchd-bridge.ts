import { spawn } from 'child_process'
import { writeFileSync, readFileSync, existsSync, mkdirSync, unlinkSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import { log } from './logger'
import { shellQuote } from './shell-quote'
import type { Server } from '../../src/types'

/**
 * macOS TCC "Local Network" is bound to the app bundle.
 * Child processes of Shelflux inherit that restriction → ssh/nc get
 * "No route to host" while Terminal works.
 *
 * Workaround: launch the command via launchd (`launchctl submit`),
 * whose responsible process is launchd — not Shelflux — so network
 * policy matches other system tools.
 */

function label(safe: string): string {
  return `com.shelflux.bridge.${safe}`
}

function safeId(server: Server): string {
  return `${(server.id || 's').replace(/[^\w.-]/g, '_')}_${Date.now().toString(36)}`
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export async function launchdRun(
  argv: string[],
  opts?: { timeoutMs?: number; env?: Record<string, string> }
): Promise<{ code: number; stdout: string; stderr: string; usedLaunchd: boolean }> {
  const uid = process.getuid?.() ?? 501
  const id = safeId({ id: `t${uid}` } as Server)
  const dir = join(homedir(), '.shelflux')
  mkdirSync(dir, { recursive: true })
  const out = join(dir, `ld-${id}.out`)
  const err = join(dir, `ld-${id}.err`)
  const codeFile = join(dir, `ld-${id}.code`)
  const scriptPath = join(dir, `ld-${id}.sh`)
  writeFileSync(out, '')
  writeFileSync(err, '')
  try {
    unlinkSync(codeFile)
  } catch {
    /* 首次不存在 */
  }

  const envExports = Object.entries(opts?.env || {})
    .map(([k, v]) => `export ${k}=${shellQuote(v)}`)
    .join('\n')
  // 脚本末尾把真实退出码写入标记文件；调用方轮询该文件，而非误用 submit 的退出码
  writeFileSync(
    scriptPath,
    `#!/bin/sh\n${envExports}\n${argv.map((a) => shellQuote(a)).join(' ')}\nprintf '%s' "$?" > ${shellQuote(codeFile)}\n`,
    { mode: 0o700 }
  )

  const lbl = label(id)
  const timeoutMs = opts?.timeoutMs ?? 12000
  const removeJob = () => {
    try {
      spawn('/bin/launchctl', ['remove', lbl], { stdio: 'ignore' })
    } catch {
      /* ignore */
    }
  }
  const cleanupFiles = () => {
    for (const f of [scriptPath, codeFile, out, err]) {
      try {
        unlinkSync(f)
      } catch {
        /* ignore */
      }
    }
  }

  // 提交 job；submit 本身立即返回，其退出码只代表“是否提交成功”
  const submitted = await new Promise<boolean>((resolve) => {
    let done = false
    const settle = (v: boolean) => {
      if (!done) {
        done = true
        resolve(v)
      }
    }
    const lc = spawn(
      '/bin/launchctl',
      ['submit', '-l', lbl, '-o', out, '-e', err, '--', '/bin/sh', scriptPath],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    )
    lc.on('error', () => settle(false))
    lc.on('close', (c) => settle(c === 0))
    setTimeout(() => settle(true), 2000)
  })

  if (!submitted) {
    // launchctl 不可用/提交失败：直接 spawn 脚本，读真实退出码
    return await new Promise((resolve) => {
      const child = spawn(scriptPath, { stdio: ['ignore', 'pipe', 'pipe'] })
      let so = ''
      let se = ''
      child.stdout?.on('data', (d) => (so += d.toString()))
      child.stderr?.on('data', (d) => (se += d.toString()))
      let done = false
      const finish = (code: number) => {
        if (done) return
        done = true
        clearTimeout(t)
        cleanupFiles()
        resolve({ code, stdout: so, stderr: se, usedLaunchd: false })
      }
      const t = setTimeout(() => {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
        finish(124)
      }, timeoutMs)
      child.on('close', (c) => finish(c ?? 1))
      child.on('error', () => finish(1))
    })
  }

  // 轮询退出码标记文件，确保读到的是命令真正完成后的输出
  const deadline = Date.now() + timeoutMs
  let code: number | null = null
  while (Date.now() < deadline) {
    if (existsSync(codeFile)) {
      const raw = readFileSync(codeFile, 'utf8').trim()
      code = Number.isFinite(parseInt(raw, 10)) ? parseInt(raw, 10) : 1
      break
    }
    await sleep(80)
  }
  const stdout = existsSync(out) ? readFileSync(out, 'utf8') : ''
  const stderr = existsSync(err) ? readFileSync(err, 'utf8') : ''
  removeJob()
  cleanupFiles()
  const finalCode = code === null ? 124 : code
  log('launchdRun', argv[0], 'code', finalCode, {
    stdout: stdout.slice(0, 200),
    stderr: stderr.slice(0, 200)
  })
  return { code: finalCode, stdout, stderr, usedLaunchd: true }
}

/** Probe TCP via launchd nc — should work like Terminal if TCC is the issue */
export async function launchdTcpProbe(host: string, port: number): Promise<boolean> {
  const r = await launchdRun(['/usr/bin/nc', '-z', '-w', '5', host, String(port)], {
    timeoutMs: 8000
  })
  return r.code === 0
}

/** Diagnostic bundle for Settings / toast */
export async function netDiagnostics(serverHost: string, port = 22): Promise<string> {
  const lines: string[] = []
  lines.push(`目标 ${serverHost}:${port}`)

  // direct node (Shelflux process)
  try {
    const net = await import('net')
    const ok = await new Promise<boolean>((resolve) => {
      const s = net.connect({ host: serverHost, port, family: 4 })
      const t = setTimeout(() => {
        s.destroy()
        resolve(false)
      }, 4000)
      s.once('connect', () => {
        clearTimeout(t)
        s.destroy()
        resolve(true)
      })
      s.once('error', () => {
        clearTimeout(t)
        resolve(false)
      })
    })
    lines.push(`应用内 net.connect：${ok ? '成功' : '失败'}`)
  } catch (e) {
    lines.push(`应用内 net.connect：异常 ${e}`)
  }

  // spawn nc from app
  try {
    const { spawn } = await import('child_process')
    const code = await new Promise<number>((resolve) => {
      const c = spawn('/usr/bin/nc', ['-z', '-w', '4', serverHost, String(port)])
      c.on('close', (x) => resolve(x ?? 1))
      c.on('error', () => resolve(1))
      setTimeout(() => {
        try {
          c.kill()
        } catch {
          /* ignore */
        }
        resolve(124)
      }, 5000)
    })
    lines.push(`应用内 spawn nc：${code === 0 ? '成功' : '失败(' + code + ')'}`)
  } catch (e) {
    lines.push(`应用内 spawn nc：异常 ${e}`)
  }

  // launchd nc
  const ld = await launchdTcpProbe(serverHost, port)
  lines.push(`launchd nc：${ld ? '成功' : '失败'}`)

  lines.push('若仅 launchd 成功，请在系统设置中允许 Shelflux 使用「本地网络」。')
  return lines.join('\n')
}
