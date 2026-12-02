import { createHash } from 'crypto'
import { createReadStream } from 'fs'
import { shellQuote } from './shell-quote'
import type { Server } from '../../src/types'

export type ChecksumAlgo = 'md5' | 'sha256'

/**
 * 解析校验和命令输出（纯函数，供单测）。兼容：
 *  - GNU:   "d41d8cd98f00b204e9800998ecf8427e  /path/file"（两空格或 *二进制标记）
 *  - sha256: "e3b0c442...  /path/file"
 *  - macOS md5: "MD5 (file) = d41d8cd9..."
 *  - BSD shasum: "e3b0c442...  file"
 * 返回小写十六串；无法识别返回 null。
 */
export function parseHashOutput(raw: string): string | null {
  const text = (raw || '').trim()
  if (!text) return null
  // "ALGO (name) = hash"（macOS md5 / openssl 风格）
  const paren = text.match(/=\s*([0-9a-fA-F]{32}|[0-9a-fA-F]{64})\s*$/)
  if (paren) return paren[1].toLowerCase()
  for (const line of text.split('\n')) {
    const cols = line.trim().split(/\s+/)
    if (cols.length >= 2) {
      const first = cols[0]
      if (/^(MD5|SHA1|SHA256|SHA512)$/i.test(first) && cols.length >= 4 && cols[2] === '=') {
        return cols[3].toLowerCase()
      }
      if (/^[0-9a-fA-F]{32}$|^[0-9a-fA-F]{64}$/.test(first)) return first.toLowerCase()
    }
  }
  // 整行就是裸哈希
  if (/^[0-9a-fA-F]{32}$|^[0-9a-fA-F]{64}$/.test(text)) return text.toLowerCase()
  return null
}

/** 本地文件流式哈希 */
export function localFileHash(path: string, algo: ChecksumAlgo): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash(algo)
    const rs = createReadStream(path)
    rs.on('data', (d) => hash.update(d))
    rs.on('error', reject)
    rs.on('end', () => resolve(hash.digest('hex')))
  })
}

/** 远端文件哈希：exec md5sum/sha256sum，macOS 远端回退 md5 -q / shasum -a 256 */
export async function remoteFileHash(
  server: Server,
  remotePath: string,
  algo: ChecksumAlgo
): Promise<string> {
  const { sshExec } = await import('./ssh-pool')
  const primary = algo === 'md5' ? `md5sum ${shellQuote(remotePath)}` : `sha256sum ${shellQuote(remotePath)}`
  const fallback = algo === 'md5' ? `md5 -q ${shellQuote(remotePath)}` : `shasum -a 256 ${shellQuote(remotePath)}`
  let r: Awaited<ReturnType<typeof sshExec>>
  try {
    r = await sshExec(server, primary, 60_000)
  } catch (err) {
    throw new Error(`无法在远端执行 ${algo === 'md5' ? 'md5sum' : 'sha256sum'}：${err instanceof Error ? err.message : String(err)}（该服务器可能禁用了 shell 执行）`)
  }
  let out = r.stdout
  if (r.code !== 0 || !parseHashOutput(out)) {
    // macOS 远端没有 GNU md5sum/sha256sum → 回退
    try {
      const r2 = await sshExec(server, fallback, 60_000)
      if (r2.code === 0) out = r2.stdout
    } catch {
      /* 保持首次输出 */
    }
  }
  const parsed = parseHashOutput(out)
  if (!parsed) {
    throw new Error(`无法解析 ${algo.toUpperCase()} 输出：${(out || r.stderr || '').trim().slice(0, 200) || '（空）'}`)
  }
  return parsed
}
