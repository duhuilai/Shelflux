export type ConnStatus = 'connecting' | 'connected' | 'error' | 'closed'

/** 断开/失败时是否展示重连浮层（连接中、已连接不显示） */
export function shouldShowReconnect(status: ConnStatus): boolean {
  return status === 'error' || status === 'closed'
}

/** 浮层标题 */
export function reconnectTitle(status: ConnStatus): string {
  return status === 'error' ? '连接失败' : '连接已关闭'
}

/** 顶部状态文案 */
export function statusLabel(status: ConnStatus): string {
  switch (status) {
    case 'connecting':
      return '连接中...'
    case 'connected':
      return '已连接'
    case 'error':
      return '连接失败'
    default:
      return '已断开'
  }
}

/** 服务器主动关闭会话时的提示（长时间未操作最常见） */
export const CLOSED_HINT = '连接已关闭（长时间未操作或网络中断）。点击「重新连接」或按 Ctrl/Cmd+R 恢复会话。'
