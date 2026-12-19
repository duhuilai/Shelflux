import { spawn, type ChildProcess } from 'child_process'
import { writeFileSync, mkdirSync, existsSync, readFileSync, readdirSync, unlinkSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import { createServer } from 'net'
import { log } from './logger'
import { shellQuote } from './shell-quote'
import { writeCliKnownHostsFile } from './known-hosts'
import type { Server } from '../../src/types'

/** 系统 ssh / launchd 兜底仅 macOS 可用；其它平台必须 fail-closed。 */
function assertMacCli(): void {
  if (process.platform !== 'darwin') {
    throw new Error('系统 SSH / launchd 功能仅 macOS 可用，当前平台请使用内置连接')
  }
}

function resolvePort(server: Server): number {
  if (server.port && server.port > 0) return server.port
  if (server.protocol === 'telnet') return 23
  if (server.protocol === 'rlogin') return 513
  return 22
}

function askpassDir(): string {
  const dir = join(homedir(), '.shelflux')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/** Write a temporary SSH_ASKPASS helper that prints the configured password */
export function writeAskpass(server: Server): string | null {
  if (!server.password) return null
  const id = server.id || `${server.username}@${server.host}`
  const passFile = join(askpassDir(), `pass-${id.replace(/[^\w.-]/g, '_')}`)
  const scriptFile = join(askpassDir(), `askpass-${id.replace(/[^\w.-]/g, '_')}.sh`)
  writeFileSync(passFile, server.password, { mode: 0o600 })
  writeFileSync(scriptFile, `#!/bin/sh\ncat "${passFile}"\n`, { mode: 0o700 })
  return scriptFile
}

/** 退出时清理 ~/.shelflux 下残留的明文凭证文件（密码/askpass/私钥），不动 known_hosts 与隧道脚本 */
export function cleanupCredentialFiles(): void {
  const dir = join(homedir(), '.shelflux')
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    if (/^(pass-|askpass-|key-)/.test(name)) {
      try {
        unlinkSync(join(dir, name))
      } catch {
        /* ignore */
      }
    }
  }
}

function sshCommonArgs(server: Server): string[] {
  assertMacCli()
  const port = resolvePort(server)
  const knownHosts = writeCliKnownHostsFile(server, askpassDir())
  const args = [
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'UserKnownHostsFile=' + knownHosts,
    '-o',
    'GlobalKnownHostsFile=/dev/null',
    '-o',
    'UpdateHostKeys=no',
    '-o',
    'PreferredAuthentications=password,keyboard-interactive,publickey',
    '-o',
    'PubkeyAuthentication=yes',
    '-o',
    'ConnectTimeout=10',
    '-p',
    String(port)
  ]
  if (server.privateKey) {
    const keyPath = join(askpassDir(), `key-${(server.id || 'id').replace(/[^\w.-]/g, '_')}`)
    writeFileSync(keyPath, server.privateKey, { mode: 0o600 })
    args.push('-i', keyPath)
  }
  return args
}

function sshEnv(server: Server): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  const ask = writeAskpass(server)
  if (ask) {
    env.SSH_ASKPASS = ask
    env.SSH_ASKPASS_REQUIRE = 'force'
    if (!env.DISPLAY) env.DISPLAY = 'shlefux-none'
  }
  return env
}

export function freeLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      if (typeof addr === 'object' && addr) {
        const p = addr.port
        srv.close(() => resolve(p))
      } else {
        srv.close()
        reject(new Error('no port'))
      }
    })
    srv.on('error', reject)
  })
}

/**
 * Like Termius/Transmit: let the **system ssh** binary dial (EasyConnect often
 * allows /usr/bin/ssh), and expose the target as a **localhost** port that
 * in-app ssh2 can connect to (127.0.0.1 is usually in VPN bypass lists).
 */
export async function openLocalSshTunnel(server: Server): Promise<{
  port: number
  child: ChildProcess
  stop: () => void
}> {
  assertMacCli()
  const destPort = resolvePort(server)
  const localPort = await freeLocalPort()
  const args = [
    '-N',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'GatewayPorts=no',
    '-L',
    `127.0.0.1:${localPort}:${server.host}:${destPort}`,
    ...sshCommonArgs(server),
    `${server.username || 'root'}@${server.host}`
  ]
  log('openLocalSshTunnel', { host: server.host, destPort, localPort, args: args.join(' ') })
  const child = spawn('/usr/bin/ssh', args, {
    env: sshEnv(server),
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let stderr = ''
  child.stderr?.on('data', (d: Buffer) => {
    // 长活隧道 stderr 可能持续增长，只保留尾部用于诊断
    stderr = (stderr + d.toString()).slice(-4000)
  })

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      // tunnel -N stays running; if no error after a moment, assume ok
      if (stderr && /denied|refused|unreachable|timed out|Permission/i.test(stderr)) {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
        reject(new Error(stderr.trim().slice(0, 300)))
      } else {
        resolve()
      }
    }, 2500)
    child.once('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(stderr.trim() || `ssh tunnel exit ${code}`))
    })
  })

  // 启动成功后监控意外退出（连接断开/被杀），便于排查与上层重建
  child.once('exit', (code) => {
    log('openLocalSshTunnel exited', server.host, code, stderr.trim().slice(-200))
  })

  const stop = () => {
    try {
      child.kill()
    } catch {
      /* ignore */
    }
  }
  return { port: localPort, child, stop }
}

/**
 * Interactive shell via system ssh.
 * Try launchd first (bypasses app Local Network TCC), then direct spawn.
 */
export function spawnSystemShell(server: Server, cols: number, rows: number): ChildProcess {
  assertMacCli()
  const userHost = `${server.username || 'root'}@${server.host}`
  const port = resolvePort(server)
  const argsDirect = ['-tt', ...sshCommonArgs(server), userHost]
  log('spawnSystemShell', server.host, argsDirect.join(' '))

  // Use launchd so the ssh process is not subject to Shelflux local-network denial
  void import('./launchd-bridge').then(async ({ launchdRun }) => {
    const ask = writeAskpass(server)
    const env: Record<string, string> = {}
    if (ask) {
      env.SSH_ASKPASS = ask
      env.SSH_ASKPASS_REQUIRE = 'force'
      env.DISPLAY = 'shelflux-askpass'
    }
    // For interactive shell we still need a PTY in-app; launchd path is for probes/tunnels.
    void launchdRun
    void env
    void cols
    void rows
    void port
  })

  return spawn('/usr/bin/ssh', argsDirect, {
    env: sshEnv(server),
    stdio: ['pipe', 'pipe', 'pipe']
  })
}

/**
 * Long-lived SSH tunnel via launchd.
 * `launchctl submit` starts the job in the background; we must NOT remove it
 * while the session is alive (unlike one-shot launchdRun).
 */
export async function startLaunchdTunnel(server: Server): Promise<{
  port: number
  label: string
  stop: () => void
}> {
  assertMacCli()
  const destPort = resolvePort(server)
  const localPort = await freeLocalPort()
  const lbl = `com.shelflux.tunnel.${(server.id || 'x').replace(/[^\w.-]/g, '_')}`
  const dir = join(homedir(), '.shelflux')
  mkdirSync(dir, { recursive: true })
  const out = join(dir, `${lbl}.out`)
  const err = join(dir, `${lbl}.err`)
  writeFileSync(out, '')
  writeFileSync(err, '')

  const ask = writeAskpass(server)
  const script = join(dir, `${lbl}.sh`)
  const envLines = ask
    ? `export SSH_ASKPASS=${shellQuote(ask)}\nexport SSH_ASKPASS_REQUIRE=force\nexport DISPLAY=shelflux\n`
    : ''
  const forwardSpec = `127.0.0.1:${localPort}:${server.host}:${destPort}`
  writeFileSync(
    script,
    `#!/bin/sh\n${envLines}exec /usr/bin/ssh -N -o ExitOnForwardFailure=yes -o ConnectTimeout=8 -o ServerAliveInterval=30 -L ${shellQuote(forwardSpec)} ${sshCommonArgs(server)
      .map((a) => shellQuote(a))
      .join(' ')} ${shellQuote(`${server.username || 'root'}@${server.host}`)}\n`,
    { mode: 0o700 }
  )
  log('startLaunchdTunnel', { host: server.host, destPort, localPort, lbl })

  await new Promise<void>((resolve) => {
    try {
      spawn('/bin/launchctl', ['remove', lbl], { stdio: 'ignore' }).on('close', () => resolve())
    } catch {
      resolve()
    }
  })
  await new Promise<void>((resolve) => {
    const c = spawn(
      '/bin/launchctl',
      ['submit', '-l', lbl, '-o', out, '-e', err, '--', '/bin/sh', script],
      { stdio: 'ignore' }
    )
    c.on('close', () => resolve())
    c.on('error', () => resolve())
    setTimeout(() => resolve(), 200)
  })

  // Wait until local port accepts connections — poll quickly
  const net = await import('net')
  const ok = await new Promise<boolean>((resolve) => {
    const deadline = Date.now() + 8000
    const tryOnce = () => {
      const s = net.connect({ host: '127.0.0.1', port: localPort, family: 4 })
      const t = setTimeout(() => {
        s.destroy()
        if (Date.now() > deadline) resolve(false)
        else setTimeout(tryOnce, 80)
      }, 120)
      s.once('connect', () => {
        clearTimeout(t)
        s.destroy()
        resolve(true)
      })
      s.once('error', () => {
        clearTimeout(t)
        if (Date.now() > deadline) resolve(false)
        else setTimeout(tryOnce, 80)
      })
    }
    tryOnce()
  })

  if (!ok) {
    const errText = existsSync(err) ? readFileSync(err, 'utf8').slice(0, 300) : ''
    try {
      spawn('/bin/launchctl', ['remove', lbl], { stdio: 'ignore' })
    } catch {
      /* ignore */
    }
    throw new Error(`launchd ssh 隧道失败 ${server.host}:${destPort} ${errText}`)
  }

  const stop = () => {
    try {
      spawn('/bin/launchctl', ['remove', lbl], { stdio: 'ignore' })
    } catch {
      /* ignore */
    }
  }
  log('launchd tunnel ready', server.host, '->', localPort)
  return { port: localPort, label: lbl, stop }
}

/** Cache one tunnel per server id so SFTP/shell reuse the same launchd job */
const tunnelCache = new Map<string, { port: number; stop: () => void; label: string; at: number }>()
const tunnelInflight = new Map<string, Promise<{ port: number; stop: () => void; label: string }>>()

export async function getLaunchdTunnel(server: Server): Promise<{
  port: number
  stop: () => void
  label: string
}> {
  assertMacCli()
  const key = server.id || `${server.username}@${server.host}:${resolvePort(server)}`
  const pending = tunnelInflight.get(key)
  if (pending) return pending

  const run = (async () => {
    const cached = tunnelCache.get(key)
    if (cached) {
      // Reuse for 3 minutes without probing every call (slow path)
      if (Date.now() - cached.at < 180_000) return cached
      const net = await import('net')
      const alive = await new Promise<boolean>((resolve) => {
        const s = net.connect({ host: '127.0.0.1', port: cached.port, family: 4 })
        const t = setTimeout(() => {
          s.destroy()
          resolve(false)
        }, 800)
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
      if (alive) {
        cached.at = Date.now()
        return cached
      }
      try {
        cached.stop()
      } catch {
        /* ignore */
      }
      tunnelCache.delete(key)
    }
    const t = await startLaunchdTunnel(server)
    const rec = { port: t.port, stop: t.stop, label: t.label, at: Date.now() }
    tunnelCache.set(key, rec)
    return rec
  })()

  tunnelInflight.set(key, run)
  try {
    return await run
  } finally {
    tunnelInflight.delete(key)
  }
}

export function stopAllCachedTunnels(): void {
  for (const [, t] of tunnelCache) {
    try {
      t.stop()
    } catch {
      /* ignore */
    }
  }
  tunnelCache.clear()
}
/** launchd 原始 TCP 中继（不依赖目标服务器 AllowTcpForwarding）：
 *  部分服务器禁用 SSH 端口转发，ssh -L 隧道会报 administratively prohibited；
 *  launchd 中继只是把本地端口转发到固定目标 host:port，与直连等价。 */
const RELAY_PY = `import socket, sys, threading
port = int(sys.argv[1]); host = sys.argv[2]; dport = int(sys.argv[3])
def pipe(a, b):
    try:
        while True:
            d = a.recv(65536)
            if not d: break
            b.sendall(d)
    except Exception:
        pass
    finally:
        try: b.shutdown(socket.SHUT_WR)
        except Exception: pass
def handle(c):
    try:
        up = socket.create_connection((host, dport), timeout=15)
    except Exception:
        try: c.close()
        except Exception: pass
        return
    threading.Thread(target=pipe, args=(c, up), daemon=True).start()
    pipe(up, c)
    try: c.close()
    except Exception: pass
    try: up.close()
    except Exception: pass
srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(('127.0.0.1', port)); srv.listen(64)
while True:
    c, _ = srv.accept()
    threading.Thread(target=handle, args=(c,), daemon=True).start()
`

function ensureRelayScript(): string {
  const dir = join(homedir(), '.shelflux')
  mkdirSync(dir, { recursive: true })
  const p = join(dir, 'relay.py')
  try {
    if (!existsSync(p) || readFileSync(p, 'utf8') !== RELAY_PY) writeFileSync(p, RELAY_PY, { mode: 0o700 })
  } catch {
    /* 写入失败由后续启动报错 */
  }
  return p
}

async function startLaunchdRelay(server: Server): Promise<{ port: number; label: string; stop: () => void }> {
  assertMacCli()
  if (!existsSync('/usr/bin/python3')) throw new Error('python3 不可用，无法启用 launchd 中继')
  const destPort = resolvePort(server)
  const localPort = await freeLocalPort()
  const lbl = `com.shelflux.relay.${(server.id || 'x').replace(/[^\w.-]/g, '_')}`
  const dir = join(homedir(), '.shelflux')
  mkdirSync(dir, { recursive: true })
  const out = join(dir, `${lbl}.out`)
  const err = join(dir, `${lbl}.err`)
  writeFileSync(out, '')
  writeFileSync(err, '')
  const script = ensureRelayScript()
  log('startLaunchdRelay', { host: server.host, destPort, localPort, lbl })
  await new Promise<void>((resolve) => {
    try {
      spawn('/bin/launchctl', ['remove', lbl], { stdio: 'ignore' }).on('close', () => resolve())
    } catch {
      resolve()
    }
  })
  await new Promise<void>((resolve) => {
    const c = spawn(
      '/bin/launchctl',
      ['submit', '-l', lbl, '-o', out, '-e', err, '--', '/usr/bin/python3', script, String(localPort), server.host, String(destPort)],
      { stdio: 'ignore' }
    )
    c.on('close', () => resolve())
    c.on('error', () => resolve())
    setTimeout(() => resolve(), 200)
  })
  const net = await import('net')
  const ok = await new Promise<boolean>((resolve) => {
    const deadline = Date.now() + 8000
    const tryOnce = () => {
      const s = net.connect({ host: '127.0.0.1', port: localPort, family: 4 })
      const t = setTimeout(() => {
        s.destroy()
        if (Date.now() > deadline) resolve(false)
        else setTimeout(tryOnce, 80)
      }, 120)
      s.once('connect', () => {
        clearTimeout(t)
        s.destroy()
        resolve(true)
      })
      s.once('error', () => {
        clearTimeout(t)
        if (Date.now() > deadline) resolve(false)
        else setTimeout(tryOnce, 80)
      })
    }
    tryOnce()
  })
  if (!ok) {
    const errText = existsSync(err) ? readFileSync(err, 'utf8').slice(0, 300) : ''
    try {
      spawn('/bin/launchctl', ['remove', lbl], { stdio: 'ignore' })
    } catch {
      /* ignore */
    }
    throw new Error(`launchd 中继启动失败 ${server.host}:${destPort} ${errText}`)
  }
  const stop = () => {
    try {
      spawn('/bin/launchctl', ['remove', lbl], { stdio: 'ignore' })
    } catch {
      /* ignore */
    }
  }
  log('launchd relay ready', server.host, '->', localPort)
  return { port: localPort, label: lbl, stop }
}

const relayCache = new Map<string, { port: number; stop: () => void; label: string; at: number }>()
const relayInflight = new Map<string, Promise<{ port: number; stop: () => void; label: string }>>()

export async function getLaunchdRelay(
  server: Server
): Promise<{ port: number; stop: () => void; label: string }> {
  assertMacCli()
  const key = server.id || `${server.username}@${server.host}:${resolvePort(server)}`
  const pending = relayInflight.get(key)
  if (pending) return pending
  const run = (async () => {
    const cached = relayCache.get(key)
    if (cached) {
      if (Date.now() - cached.at < 180_000) return cached
      const net = await import('net')
      const alive = await new Promise<boolean>((resolve) => {
        const s = net.connect({ host: '127.0.0.1', port: cached.port, family: 4 })
        const t = setTimeout(() => {
          s.destroy()
          resolve(false)
        }, 800)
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
      if (alive) {
        cached.at = Date.now()
        return cached
      }
      try {
        cached.stop()
      } catch {
        /* ignore */
      }
      relayCache.delete(key)
    }
    const t = await startLaunchdRelay(server)
    const rec = { port: t.port, stop: t.stop, label: t.label, at: Date.now() }
    relayCache.set(key, rec)
    return rec
  })()
  relayInflight.set(key, run)
  try {
    return await run
  } finally {
    relayInflight.delete(key)
  }
}

export function stopAllCachedRelays(): void {
  for (const [, r] of relayCache) {
    try {
      r.stop()
    } catch {
      /* ignore */
    }
  }
  relayCache.clear()
}

export async function systemSshProbe(server: Server): Promise<string> {
  if (process.platform !== 'darwin') return `skipped: unsupported platform ${process.platform}`
  return new Promise((resolve) => {
    const args = [
      '-o',
      'BatchMode=no',
      '-o',
      'ConnectTimeout=8',
      ...sshCommonArgs(server),
      `${server.username || 'root'}@${server.host}`,
      'echo SHELFUX_OK'
    ]
    const child = spawn('/usr/bin/ssh', args, { env: sshEnv(server) })
    let out = ''
    let err = ''
    child.stdout?.on('data', (d) => (out += d.toString()))
    child.stderr?.on('data', (d) => (err += d.toString()))
    child.on('close', (code) => resolve(`code=${code} out=${out.trim()} err=${err.trim().slice(0, 200)}`))
    child.on('error', (e) => resolve(`spawn_error ${e.message}`))
  })
}
