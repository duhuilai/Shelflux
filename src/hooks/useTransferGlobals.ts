import { useEffect } from 'react'
import { api } from '@/lib/ipc'
import { formatBytes, useTransferStore } from '@/stores/transfer-store'
import { useSettingsStore } from '@/stores/settings-store'
import { useServerStore } from '@/stores/server-store'
import { mergeRestoredQueue, unfinishedTransfers } from '@/lib/queue-persist'

const DIR_LABEL: Record<string, string> = {
  upload: '上传',
  download: '下载',
  copy: '复制',
  delete: '删除'
}

let started = false
const notifyMeta = new Map<string, { start: number; prev: string }>()

/**
 * 传输队列的全局副作用（每个应用实例仅一份）：
 * - 未完成任务去抖落盘
 * - 启动恢复上次退出留下的任务（结果写入 store.restoredIds）
 * - 传输完成系统通知
 *
 * 以前这些逻辑挂在 TransferQueue 组件内，多开 SFTP 页签会重复通知、重复落盘
 * （多实例各一个 debounce）、关闭全部 SFTP 页签后通知与落盘也随之消失。
 */
export function useTransferGlobals(): void {
  const speedLimitKBs = useSettingsStore((s) => s.transfers.speedLimitKBs)

  // 限速值同步主进程（0=不限）
  useEffect(() => {
    void api.setSpeedLimit(speedLimitKBs).catch(() => {})
  }, [speedLimitKBs])

  useEffect(() => {
    if (started) return
    started = true

    let timer: ReturnType<typeof setTimeout> | null = null
    const unsubPersist = useTransferStore.subscribe((s) => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        void api.transferQueueSave(unfinishedTransfers(s.transfers)).catch(() => {})
      }, 400)
    })

    void (async () => {
      try {
        const loaded = await api.transferQueueLoad()
        if (!loaded.length) return
        const byId = new Map(useServerStore.getState().servers.map((sv) => [sv.id, sv]))
        const items = mergeRestoredQueue(
          new Set(useTransferStore.getState().transfers.map((t) => t.id)),
          loaded,
          (id) => byId.get(id)
        )
        if (!items.length) return
        const store = useTransferStore.getState()
        for (const it of items) store.upsert(it)
        store.setRestoredIds(items.map((t) => t.id))
      } catch {
        /* 无 preload / 读失败：静默 */
      }
    })()

    const unsubNotify = useTransferStore.subscribe((s) => {
      const now = Date.now()
      for (const t of s.transfers) {
        const m = notifyMeta.get(t.id)
        if (!m) {
          notifyMeta.set(t.id, { start: now, prev: t.status })
          continue
        }
        if (m.prev !== 'done' && t.status === 'done') {
          const st = useSettingsStore.getState().transfers
          if (st.notifyOnComplete) {
            const secs = Math.max(1, Math.round((now - m.start) / 1000))
            void api
              .notifyTransferComplete({
                title: `${DIR_LABEL[t.direction] || '传输'}完成 · ${t.name}`,
                body: `${formatBytes(t.total)} · 用时 ${secs} 秒`,
                sound: st.notifySound
              })
              .catch(() => {})
          }
        }
        notifyMeta.set(t.id, { start: m.start, prev: t.status })
      }
      for (const id of [...notifyMeta.keys()]) {
        if (!s.transfers.some((t) => t.id === id)) notifyMeta.delete(id)
      }
    })

    return () => {
      if (timer) clearTimeout(timer)
      unsubPersist()
      unsubNotify()
      started = false
    }
  }, [])
}