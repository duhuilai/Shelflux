/**
 * 本地与远端路径校验（渲染层与主进程共用）。
 * 远端 SFTP 路径始终是 POSIX 语义；本地路径需要同时接受 POSIX 与 Windows 盘符/UNC。
 */

export const MAX_PATH_LENGTH = 4096

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/
const WINDOWS_INVALID_COMPONENT = /[:*?"<>|]/

function isLegalUncPath(raw: string): boolean {
  // \\server\share 或 //server/share，至少包含服务器与共享名两个非空段。
  const match = /^(?:\\\\|\/\/)([^\\/]+)[\\/]+([^\\/]+)(?:[\\/].*)?$/.exec(raw)
  if (!match) return false
  const server = match[1].trim()
  const share = match[2].trim()
  if (!server || !share) return false
  if (server === '.' || server === '..' || share === '.' || share === '..') return false
  if (WINDOWS_INVALID_COMPONENT.test(server) || WINDOWS_INVALID_COMPONENT.test(share)) return false
  return true
}

/** 本地绝对路径：POSIX `/...`、Windows `C:\...` / `C:/...` 或合法 UNC。 */
export function isLocalAbsolutePath(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  if (!raw || raw.length > MAX_PATH_LENGTH || CONTROL_CHARS.test(raw)) return false
  if (raw.startsWith('//')) return isLegalUncPath(raw)
  if (raw.startsWith('/')) return true
  if (/^[A-Za-z]:[\\/]/.test(raw)) return true
  if (raw.startsWith('\\\\')) return isLegalUncPath(raw)
  return false
}

/** 远端 SFTP 路径：只接受 POSIX 绝对路径。 */
export function isRemotePosixAbsolutePath(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= MAX_PATH_LENGTH &&
    raw.startsWith('/') &&
    !CONTROL_CHARS.test(raw)
  )
}

/** 把合法的本地根目录补成稳定形态，供同步/展示使用；不存在的路径不做文件系统访问。 */
export function trimTrailingSeparators(raw: string): string {
  if (!raw) return raw
  if (/^[A-Za-z]:[\\/]$/.test(raw)) return raw.slice(0, 2) + '\\'
  if (raw === '/' || /^\\\\[^\\/]+[\\/][^\\/]+[\\/]?$/.test(raw)) return raw.replace(/[\\/]+$/, (m, offset) => (offset === 0 ? m : ''))
  const trimmed = raw.replace(/[\\/]+$/, '')
  return trimmed || raw.slice(0, 1)
}
