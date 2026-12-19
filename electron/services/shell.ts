import { ClientChannel } from 'ssh2'
import { randomUUID } from 'crypto'
import { BrowserWindow } from 'electron'
import { Client } from 'ssh2'
import { dialServerSocket, getSshClient, resolvePort } from './ssh-pool'
import { appendSessionLog, stopSessionLog } from './session-log'
import { TelnetCodec } from './telnet-iac'
import type { Server } from '../../src/types'
import type { Socket } from 'net'

interface ShellSession {
  id: string
  client: Client
  channel: ClientChannel | Socket
  kind: 'ssh' | 'telnet' | 'rlogin'
  telnet?: TelnetCodec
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
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error('Shell 通道超时 (25s)'))
    }, 25_000)

    const onShell = (err: Error | undefined, channel: ClientChannel | undefined): void => {
      clearTimeout(timer)
      if (settled) {
        // The request timed out while queued; release any late channel immediately.
        try {
          channel?.destroy()
        } catch {
          /* channel already gone */
        }
        return
      }
      settled = true
      if (err) {
        reject(err)
        return
      }
      if (!channel) {
        reject(new Error('Shell 通道未创建'))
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
    }

    try {
      entry.client.shell({ term: 'xterm-256color', cols, rows }, onShell)
    } catch (err) {
      clearTimeout(timer)
      if (!settled) {
        settled = true
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    }
  })
}

async function connectRaw(sessionId: string, server: Server): Promise<void> {
  const port = resolvePort(server)
  const { sock } = await dialServerSocket(server, port)

  if (server.protocol === 'rlogin') {
    // rlogin handshake: \0 user\0 user\0 term/speed\0
    const user = (server.username || 'root').replace(/\0/g, '')
    sock.write(Buffer.from(`\0${user}\0${user}\0xterm/9600\0`, 'utf8'))
  }

  const telnet = server.protocol === 'telnet' ? new TelnetCodec() : undefined
  const fakeClient = new Client()
  sessions.set(sessionId, {
    id: sessionId,
    client: fakeClient,
    channel: sock,
    kind: server.protocol === 'telnet' ? 'telnet' : 'rlogin',
    telnet
  })

  sock.on('data', (buf: Buffer) => {
    if (!telnet) {
      emit(sessionId, 'data', buf.toString('utf8'))
      return
    }
    try {
      const decoded = telnet.decode(buf)
      if (decoded.replies.length) sock.write(decoded.replies)
      if (decoded.data.length) emit(sessionId, 'data', decoded.data.toString('utf8'))
    } catch (err) {
      emit(sessionId, 'error', err instanceof Error ? err.message : String(err))
    }
  })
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
  } else if (s.kind === 'telnet') {
    ;(s.channel as Socket).write(s.telnet!.encode(data))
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
