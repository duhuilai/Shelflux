/**
 * Electron IPC / navigation 安全策略（纯函数，便于自动化测试）。
 * 所有渲染进程请求都必须来自当前应用主窗口的主 frame。
 */

export interface IpcEventLike {
  sender?: unknown
  senderFrame?: unknown
}

export interface TrustedWebContentsLike {
  isDestroyed?: () => boolean
  mainFrame?: unknown
}

export function isTrustedIpcEvent(
  event: IpcEventLike | null | undefined,
  contents: TrustedWebContentsLike | null | undefined
): boolean {
  if (!event || !contents) return false
  if (contents.isDestroyed?.()) return false
  if (!event.sender || event.sender !== contents) return false
  // 只接受主 frame；iframe / 子窗口即使共享 webContents 也不允许调用特权 IPC。
  return !!event.senderFrame && event.senderFrame === contents.mainFrame
}

export function isExternalHttpUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

/** 应用页面只允许停留在当前渲染入口；开发模式允许同源 HMR 页面。 */
export function isAllowedAppNavigation(
  targetUrl: string,
  currentUrl: string,
  rendererDevUrl?: string
): boolean {
  if (!targetUrl || targetUrl === currentUrl) return true
  try {
    const target = new URL(targetUrl)
    if (rendererDevUrl) {
      const dev = new URL(rendererDevUrl)
      if (target.origin === dev.origin) return true
    }
    if (target.protocol === 'file:') {
      const current = currentUrl ? new URL(currentUrl) : null
      return !!current && current.protocol === 'file:' && target.pathname === current.pathname
    }
    return false
  } catch {
    return false
  }
}

export {
  isLocalAbsolutePath,
  isRemotePosixAbsolutePath,
  MAX_PATH_LENGTH
} from '../../src/lib/local-path'
