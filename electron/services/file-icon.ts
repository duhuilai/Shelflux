import { app } from 'electron'
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { log } from './logger'

const cache = new Map<string, string>()
let extDir: string | null = null

function ensureExtDir(): string {
  if (extDir) return extDir
  extDir = join(app.getPath('temp'), 'shelflux-ext-icons')
  if (!existsSync(extDir)) mkdirSync(extDir, { recursive: true })
  return extDir
}

/**
 * Return a data-URL PNG of the OS default icon for a file extension or directory.
 * Uses Electron app.getFileIcon — same icons as Finder/Explorer.
 */
export async function getFileIconDataUrl(
  kind: 'file' | 'dir' | 'symlink',
  name: string
): Promise<string | null> {
  const key = kind === 'dir' ? '__dir__' : (name.split('.').pop() || '').toLowerCase() || '__noext__'
  if (cache.has(key)) return cache.get(key)!

  try {
    let probe: string
    if (kind === 'dir') {
      probe = ensureExtDir()
    } else {
      const safe = key.replace(/[^\w.-]/g, '_')
      probe = join(ensureExtDir(), `probe.${safe}`)
      if (!existsSync(probe)) writeFileSync(probe, '')
    }
    const icon = await app.getFileIcon(probe, { size: 'normal' })
    const url = icon.isEmpty() ? null : icon.toDataURL()
    if (url) {
      cache.set(key, url)
      log('file icon', key, 'ok', url.length)
    } else {
      log('file icon', key, 'empty')
    }
    return url
  } catch (err) {
    log('file icon error', key, err)
    return null
  }
}
