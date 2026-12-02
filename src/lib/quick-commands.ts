import type { QuickCommand } from '@/types'

/**
 * 快捷命令纯逻辑（⌘K 面板 / 设置·快捷命令 tab 共用）。
 * 数据源恒为 settings.quickCommands，任何一处修改即时同步。
 */

/** 发送内容规则：原文 + （appendNewline 时）换行符 */
export function buildSendPayload(cmd: Pick<QuickCommand, 'content' | 'appendNewline'>): string {
  return cmd.appendNewline ? `${cmd.content}\n` : cmd.content
}

/** 搜索匹配：名称 + 内容模糊匹配（大小写不敏感，空词全量） */
export function matchQuickCommands(list: QuickCommand[], query: string): QuickCommand[] {
  const key = query.trim().toLowerCase()
  if (!key) return list
  return list.filter(
    (c) => c.name.toLowerCase().includes(key) || c.content.toLowerCase().includes(key)
  )
}

/** 行内校验：返回错误文案；null = 合法 */
export function validateQuickCommand(cmd: { name: string; content: string }): string | null {
  if (!cmd.name.trim()) return '名称不能为空'
  if (!cmd.content.trim()) return '内容不能为空'
  return null
}

/** 新增或按 id 替换，返回新数组（不改引用参数） */
export function upsertQuickCommand(list: QuickCommand[], cmd: QuickCommand): QuickCommand[] {
  const idx = list.findIndex((c) => c.id === cmd.id)
  if (idx < 0) return [...list, cmd]
  const next = [...list]
  next[idx] = cmd
  return next
}

export function removeQuickCommand(list: QuickCommand[], id: string): QuickCommand[] {
  return list.filter((c) => c.id !== id)
}

export function newQuickCommand(partial?: Partial<Omit<QuickCommand, 'id'>>): QuickCommand {
  return {
    id: crypto.randomUUID(),
    name: '',
    content: '',
    appendNewline: true,
    ...partial
  }
}
