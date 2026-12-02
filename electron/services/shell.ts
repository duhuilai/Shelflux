import { ClientChannel } from 'ssh2'
import { randomUUID } from 'crypto'
import { BrowserWindow } from 'electron'
import { Client } from 'ssh2'
import { getSshClient, buildConnectConfig, resolvePort } from './ssh-pool'
import { appendSessionLog, stopSessionLog } from './session-log'
import type { Server } from '../../src/types'
import type { Socket } from 'net'

interface ShellSession {
  id: string
  client: Client
  channel: ClientChannel | Socket
  kind: 'ssh' | 'telnet' | 'rlogin'
}

const sessions = new Map<string, ShellSession>()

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

export async function shellConnect(
  server: Server,
  cols = 80,
  rows = 24,
  jump?: Server
): Promise<string> {
  const sessionId = randomUUID()

  if (server.protocol === 'telnet' || server.protocol === 'rlogin') {
    await connectRaw(sessionId, server)
    return sessionId
  }

  // ProxyJump / Agent 转发的细节在 ssh-pool（buildConnectConfig + connectSsh）处理
  const entry = await getSshClient(server, jump)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Shell 通道超时 (25s)')), 25_000)
    entry.client.shell({ term: 'xterm-256color', cols, rows }, (err, channel) => {
      clearTimeout(timer)
      if (err) {
        reject(err)
        return
      }
      sessions.set(sessionId, {
        id: sessionId,
        client: entry.client,
        channel,
        kind: 'ssh'
      })
      channel.on('data', (buf: Buffer) => emit(sessionId, 'data', buf.toString('utf8')))
      channel.stderr.on('data', (buf: Buffer) => emit(sessionId, 'error', buf.toString('utf8')))
      channel.on('error', (err: Error) => emit(sessionId, 'error', err.message))
      channel.on('close', () => {
        // shellClose may have already removed the session and emitted closed
        if (!sessions.has(sessionId)) return
        sessions.delete(sessionId)
        stopSessionLog(sessionId)
        emitClosed(sessionId)
      })
      resolve(sessionId)
    })
  })
}

async function connectRaw(sessionId: string, server: Server): Promise<void> {
  const net = await import('net')
  const port = resolvePort(server)
  let sock: Socket

  if (server.proxy && server.proxy.kind !== 'none' && server.proxy.host) {
    // reuse simple TCP via proxy by reusing connect logic through a tiny local connect
    // For telnet/rlogin through proxy we open proxy then CONNECT/SOCKS — simplified: direct TCP if proxy fail
    sock = await new Promise((resolve, reject) => {
      const s = net.connect({ host: server.proxy!.host, port: server.proxy!.port })
      s.setTimeout(15000)
      s.once('connect', () => {
        s.setTimeout(0)
        resolve(s)
      })
      s.once('timeout', () => {
        s.destroy()
        reject(new Error('代理连接超时'))
      })
      s.once('error', reject)
    })
    // After proxy TCP, issue HTTP CONNECT if http
    if (server.proxy!.kind === 'http') {
      await new Promise<void>((resolve, reject) => {
        sock.write(`CONNECT ${server.host}:${port} HTTP/1.1\r\nHost: ${server.host}:${port}\r\n\r\n`)
        let buf = ''
        const onData = (c: Buffer) => {
          buf += c.toString()
          if (buf.includes('\r\n\r\n')) {
            sock.removeListener('data', onData)
            if (buf.includes('200')) resolve()
            else reject(new Error('代理 CONNECT 失败'))
          }
        }
        sock.on('data', onData)
      })
    }
  } else {
    sock = await new Promise((resolve, reject) => {
      const s = net.connect({ host: server.host, port })
      s.setTimeout(15000)
      s.once('connect', () => {
        s.setTimeout(0)
        resolve(s)
      })
      s.once('timeout', () => {
        s.destroy()
        reject(new Error('连接超时'))
      })
      s.once('error', reject)
    })
  }

  if (server.protocol === 'rlogin') {
    // rlogin handshake: \0 user\0 user\0 term/speed\0
    const user = server.username || 'root'
    sock.write(`\0${user}\0${user}\0xterm/9600\0`)
  }

  const fakeClient = new Client()
  sessions.set(sessionId, {
    id: sessionId,
    client: fakeClient,
    channel: sock,
    kind: server.protocol === 'telnet' ? 'telnet' : 'rlogin'
  })

  sock.on('data', (buf: Buffer) => emit(sessionId, 'data', buf.toString('utf8')))
  sock.on('error', (err: Error) => emit(sessionId, 'error', err.message))
  sock.on('close', () => {
    if (!sessions.has(sessionId)) return
    sessions.delete(sessionId)
    stopSessionLog(sessionId)
    emitClosed(sessionId)
  })
}

export function shellWrite(sessionId: string, data: string): void {
  const s = sessions.get(sessionId)
  if (!s) return
  if (s.kind === 'ssh') {
    ;(s.channel as ClientChannel).write(data)
  } else {
    ;(s.channel as Socket).write(data)
  }
}

export function shellResize(sessionId: string, cols: number, rows: number): void {
  const s = sessions.get(sessionId)
  if (!s || s.kind !== 'ssh') return
  try {
    ;(s.channel as ClientChannel).setWindow(rows, cols, 0, 0)
  } catch {
    /* ignore */
  }
}

export function shellClose(sessionId: string): void {
  const s = sessions.get(sessionId)
  if (!s) return
  sessions.delete(sessionId)
  stopSessionLog(sessionId)
  try {
    if (s.kind === 'ssh') {
      ;(s.channel as ClientChannel).end()
    } else {
      ;(s.channel as Socket).destroy()
    }
  } catch {
    /* ignore */
  }
  emitClosed(sessionId)
}

export function closeAllShells(): void {
  for (const id of [...sessions.keys()]) shellClose(id)
}
