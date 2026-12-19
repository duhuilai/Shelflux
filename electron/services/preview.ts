import {
  closeSync,
  createWriteStream,
  openSync,
  readFileSync,
  readSync,
  statSync,
  unlinkSync,
  existsSync
} from 'fs'
import { extname, join } from 'path'
import { getSftp } from './ssh-pool'
import {
  PREVIEW_MAX_DIM,
  runSips,
  thumbCacheDir,
  thumbKeyOf,
  thumbPathsFor,
  readThumbCache,
  writeThumbFail,
  remoteStat,
  pruneThumbCache
} from './thumb'
import type { Server } from '../../src/types'
import { isLocalAbsolutePath, isRemotePosixAbsolutePath } from '../../src/lib/local-path'

export const PREVIEW_TEXT_BYTES = 256 * 1024
export const PREVIEW_IMAGE_MAX_BYTES = 20 * 1024 * 1024

export interface TextPreview {
  text: string
  truncated: boolean
  size: number
}

/**
 * 截去缓冲区尾部不完整的 UTF-8 多字节序列（纯函数，供单测）。
 * 从末尾回扫连续 continuation byte（10xxxxxx），找到起始字节后，
 * 若实际字节数不足该起始字节声明的长度则整段丢弃。
 */
export function stripPartialUtf8(buf: Buffer): Buffer {
  for (let i = 1; i <= Math.min(4, buf.length); i++) {
    const b = buf[buf.length - i]
    if ((b & 0xc0) === 0x80) continue
    const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1
    return i >= need ? buf : buf.subarray(0, buf.length - i)
  }
  return buf
}

export function localTextHead(path: string, maxBytes = PREVIEW_TEXT_BYTES): TextPreview {
  if (!isLocalAbsolutePath(path)) throw new Error('无效本地路径')
  const st = statSync(path)
  const fd = openSync(path, 'r')
  try {
    const len = Math.min(maxBytes, st.size)
    const buf = Buffer.allocUnsafe(len)
    let off = 0
    while (off < len) {
      const r = readSync(fd, buf, off, len - off, off)
      if (r <= 0) break
      off += r
    }
    const head = buf.subarray(0, off)
    return {
      text: stripPartialUtf8(head).toString('utf8'),
      truncated: st.size > off,
      size: st.size
    }
  } finally {
    closeSync(fd)
  }
}

/** 流式读远端文件前 maxBytes 字节 */
async function sftpReadHead(server: Server, remote: string, maxBytes: number): Promise<Buffer> {
  const sftp = await getSftp(server)
  return new Promise((res, rej) => {
    const rs = sftp.createReadStream(remote, { end: maxBytes - 1 })
    const chunks: Buffer[] = []
    let bytes = 0
    let settled = false
    const fail = (e: unknown) => {
      if (settled) return
      settled = true
      rs.destroy()
      rej(e instanceof Error ? e : new Error(String(e)))
    }
    rs.on('data', (b: Buffer) => {
      chunks.push(b)
      bytes += b.length
    })
    rs.on('error', fail)
    rs.on('close', () => {
      if (settled) return
      settled = true
      res(Buffer.concat(chunks))
    })
    rs.on('end', () => {
      if (settled) return
      settled = true
      res(Buffer.concat(chunks))
    })
  })
}

export async function remoteTextHead(
  server: Server,
  path: string,
  maxBytes = PREVIEW_TEXT_BYTES
): Promise<TextPreview> {
  if (!isRemotePosixAbsolutePath(path)) throw new Error('无效远端路径')
  const head = await sftpReadHead(server, path, maxBytes)
  let size = head.length
  try {
    const sftp = await getSftp(server)
    size = await new Promise<number>((res) => {
      sftp.stat(path, (err, st) => res(!err && st && typeof st.size === 'number' ? st.size : head.length))
    })
  } catch {
    /* 用已读长度兜底 */
  }
  return {
    text: stripPartialUtf8(head).toString('utf8'),
    truncated: size > head.length,
    size
  }
}

/** 图片预览：sips 缩到 2048 转 png 后缓存（heic/tiff 等也能出图），返回 data URL */
async function imagePreviewFrom(srcPath: string, keyPrefix: string): Promise<string> {
  const dir = thumbCacheDir()
  const st = statSync(srcPath)
  const key = thumbKeyOf(`${keyPrefix}:${srcPath}`, st.mtimeMs, st.size)
  const cached = readThumbCache(dir, key)
  if (cached) {
    if (cached.status === 'ok') return cached.dataUrl
    throw new Error(cached.reason || '预览生成失败')
  }
  const { png } = thumbPathsFor(dir, key)
  try {
    await runSips(srcPath, png, PREVIEW_MAX_DIM)
    return pngDataUrlFromFile(png)
  } catch (err) {
    writeThumbFail(dir, key)
    throw err
  }
}

function pngDataUrlFromFile(png: string): string {
  return `data:image/png;base64,${readFileSync(png).toString('base64')}`
}

export async function localImagePreview(path: string): Promise<string> {
  if (!isLocalAbsolutePath(path)) throw new Error('无效本地路径')
  const st = statSync(path)
  if (st.size > PREVIEW_IMAGE_MAX_BYTES) throw new Error('文件过大，请用默认应用打开')
  return imagePreviewFrom(path, 'local')
}

/** 远端图片预览缓存键（纯函数）：同一远端文件内容不变时稳定命中 */
export function remotePreviewKey(
  host: string,
  port: number,
  path: string,
  mtime: number,
  size: number
): string {
  return thumbKeyOf(`sftp://${host}:${port}${path}`, mtime, size)
}

export async function remoteImagePreview(server: Server, path: string): Promise<string> {
  if (!isRemotePosixAbsolutePath(path)) throw new Error('无效远端路径')
  const dir = thumbCacheDir()
  const st = await remoteStat(server, path)
  if (st.size > PREVIEW_IMAGE_MAX_BYTES) throw new Error('文件过大，请用默认应用打开')
  const key = remotePreviewKey(server.host, server.port || 22, path, st.mtime, st.size)
  const cached = readThumbCache(dir, key)
  if (cached) {
    if (cached.status === 'ok') return cached.dataUrl
    throw new Error(cached.reason || '预览生成失败')
  }
  const tmp = join(dir, `${key}.src${extname(path) || '.img'}`)
  try {
    const sftp = await getSftp(server)
    await new Promise<void>((res, rej) => {
      const rs = sftp.createReadStream(path)
      const ws = createWriteStream(tmp)
      let bytes = 0
      let settled = false
      const fail = (e: unknown) => {
        if (settled) return
        settled = true
        rs.destroy()
        ws.destroy()
        rej(e instanceof Error ? e : new Error(String(e)))
      }
      rs.on('data', (b: Buffer) => {
        bytes += b.length
        if (bytes > PREVIEW_IMAGE_MAX_BYTES) fail(new Error('文件过大，请用默认应用打开'))
      })
      rs.on('error', fail)
      ws.on('error', fail)
      ws.on('close', () => {
        if (!settled) {
          settled = true
          res()
        }
      })
      rs.pipe(ws)
    })
    const { png } = thumbPathsFor(dir, key)
    await runSips(tmp, png, PREVIEW_MAX_DIM)
    pruneThumbCache(dir)
    return pngDataUrlFromFile(png)
  } catch (err) {
    writeThumbFail(dir, key)
    throw err
  } finally {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      /* ignore */
    }
  }
}
