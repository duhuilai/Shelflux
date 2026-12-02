import { create } from 'zustand'

/**
 * 终端会话注册表 + 广播输入开关（design-v1.1-ui §2.5；§2.3 分屏后按 pane 登记）。
 *
 * - 每个 PaneTerminal 在会话「连接成功」时 register（tabId + paneId → write 函数），
 *   会话断开 / 重连 / pane 卸载时 unregister。
 * - 因此注册表本身就是「当前可广播的目标集合」，天然排除已关闭会话。
 * - ⌘K 快捷命令发送复用 resolveSendTarget（活动页签的聚焦 pane）。
 */

/** 注册表键：一个页签可能有多个 pane，用 tabId:paneId 区分（两者均为 UUID，不含冒号） */
export function sessionKey(tabId: string, paneId: string): string {
  return `${tabId}:${paneId}`
}

export interface SessionHandle {
  key: string
  tabId: string
  paneId: string
  /** 向该会话写入原始按键数据 */
  write: (data: string) => void
}

interface TerminalSessionState {
  handles: Record<string, SessionHandle>
  /** 每个页签当前的聚焦 pane（⌘K 发送目标） */
  tabPane: Record<string, string>
  /** 广播开关：会话级默认关闭，不持久化 */
  broadcast: boolean
  register: (h: SessionHandle) => void
  unregister: (key: string) => void
  setTabPane: (tabId: string, paneId: string) => void
  clearTabPane: (tabId: string) => void
  setBroadcast: (v: boolean) => void
}

export const useTerminalSessionStore = create<TerminalSessionState>()((set) => ({
  handles: {},
  tabPane: {},
  broadcast: false,
  register: (h) => set((s) => ({ handles: { ...s.handles, [h.key]: h } })),
  unregister: (key) =>
    set((s) => {
      if (!(key in s.handles)) return s
      const handles = { ...s.handles }
      const gone = handles[key]
      delete handles[key]
      // 目标不足两个时广播失去意义：自动关闭，避免「广播中」横幅只剩自己
      const broadcast = Object.keys(handles).length >= 2 ? s.broadcast : false
      // 聚焦 pane 已消失 → 清掉该页签的指向，避免 ⌘K 打到空句柄
      let tabPane = s.tabPane
      if (gone && tabPane[gone.tabId] === gone.paneId) {
        tabPane = { ...tabPane }
        delete tabPane[gone.tabId]
      }
      return { handles, tabPane, broadcast }
    }),
  setTabPane: (tabId, paneId) =>
    set((s) => (s.tabPane[tabId] === paneId ? s : { tabPane: { ...s.tabPane, [tabId]: paneId } })),
  clearTabPane: (tabId) =>
    set((s) => {
      if (!(tabId in s.tabPane)) return s
      const tabPane = { ...s.tabPane }
      delete tabPane[tabId]
      return { tabPane }
    }),
  setBroadcast: (v) => set({ broadcast: v })
}))

/** 当前可广播的会话数（= 打开且已连接的终端 pane 数） */
export function broadcastTargetCount(): number {
  return Object.keys(useTerminalSessionStore.getState().handles).length
}

/**
 * 广播写入：把按键同步到除 excludeKey（发起 pane 自身）外的全部已注册会话。
 * 返回实际写入的会话数（含发起方 = 返回数 + 1；发起方自身走 xterm 原生路径写入）。
 */
export function broadcastWrite(data: string, excludeKey?: string): number {
  const handles = useTerminalSessionStore.getState().handles
  let n = 0
  for (const key of Object.keys(handles)) {
    if (key === excludeKey) continue
    try {
      handles[key].write(data)
      n++
    } catch {
      /* 单个会话写入失败不阻断其余广播 */
    }
  }
  return n
}

/**
 * ⌘K 发送目标：活动页签聚焦 pane 的句柄。
 * 聚焦 pane 尚未在册（连接中/刚切换）时回落到该页签任一在册会话，避免发送按钮误灰。
 */
export function resolveSendTarget(activeTabId: string | null): SessionHandle | undefined {
  if (!activeTabId) return undefined
  const { handles, tabPane } = useTerminalSessionStore.getState()
  const paneId = tabPane[activeTabId]
  if (paneId) {
    const h = handles[sessionKey(activeTabId, paneId)]
    if (h) return h
  }
  for (const key of Object.keys(handles)) {
    if (handles[key].tabId === activeTabId) return handles[key]
  }
  return undefined
}
