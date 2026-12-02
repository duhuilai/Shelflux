/** 批量重命名纯逻辑（§2.11）：预览计算 + 冲突检测，供单测直接调用 */

export type RenameMode = 'findreplace' | 'regex' | 'affix'

export interface RenameOptions {
  mode: RenameMode
  /** 查找内容 / 正则表达式 / 前缀（依模式） */
  find: string
  /** 替换为 / 替换模板（$1）/ 后缀（依模式） */
  replace: string
  caseSensitive: boolean
  /** 仅正则模式：多行模式 ^$ 匹配每行 */
  multiline: boolean
}

export interface RenameEntry {
  name: string
}

export interface RenamePlanRow {
  from: string
  to: string
  /** 冲突/非法原因；非空 = 自动跳过不执行 */
  conflict?: string
  /** 名字未变（不参与执行计数） */
  unchanged?: boolean
}

export interface RenamePlan {
  rows: RenamePlanRow[]
  /** 可执行项数 M */
  ok: number
  /** 冲突跳过项数 K */
  conflicts: number
  /** 正则非法时的错误信息 */
  error?: string
}

/** 文件名非法字符：路径分隔符、NUL、纯点号 */
export function isIllegalName(name: string): boolean {
  if (!name || name === '.' || name === '..') return true
  return name.includes('/') || name.includes('\\') || name.includes('\0')
}

function transform(name: string, o: RenameOptions): string {
  if (o.mode === 'affix') return `${o.find}${name}${o.replace}`
  if (o.mode === 'findreplace') {
    if (!o.find) return name
    if (o.caseSensitive) return name.split(o.find).join(o.replace)
    // 忽略大小写的全量字面替换
    const esc = o.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return name.replace(new RegExp(esc, 'gi'), o.replace)
  }
  // regex
  const re = new RegExp(o.find, o.caseSensitive ? (o.multiline ? 'gm' : 'g') : 'gmi')
  return name.replace(re, o.replace)
}

/**
 * 计算重命名预览：
 * - 正则非法 → 返回 { rows: [], ok: 0, conflicts: 0, error }
 * - 与未选中文件重名 → 冲突「与现有文件重名」
 * - 批次内新名重复（忽略大小写）→ 冲突「新名称重复」
 * - 非法字符 / 空名 / . / .. → 冲突「含非法字符」
 * - 新旧相同 → unchanged（不计数、不执行）
 */
export function planBatchRename(entries: RenameEntry[], otherNames: string[], o: RenameOptions): RenamePlan {
  if (o.mode === 'regex' && o.find) {
    try {
      new RegExp(o.find)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { rows: entries.map((e) => ({ from: e.name, to: e.name, unchanged: true })), ok: 0, conflicts: 0, error: msg }
    }
  }
  if (o.mode === 'regex' && !o.find) {
    return {
      rows: entries.map((e) => ({ from: e.name, to: e.name, unchanged: true })),
      ok: 0,
      conflicts: 0,
      error: '正则不能为空'
    }
  }

  const otherLower = new Set(otherNames.map((n) => n.toLowerCase()))
  const seen = new Map<string, string>() // lowercased new name → original
  const rows: RenamePlanRow[] = []
  let ok = 0
  let conflicts = 0
  for (const e of entries) {
    let to: string
    try {
      to = transform(e.name, o)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      rows.push({ from: e.name, to: e.name, conflict: `替换失败：${msg}` })
      conflicts++
      continue
    }
    if (to === e.name) {
      rows.push({ from: e.name, to, unchanged: true })
      continue
    }
    if (isIllegalName(to)) {
      rows.push({ from: e.name, to, conflict: '含非法字符' })
      conflicts++
      continue
    }
    const lower = to.toLowerCase()
    if (otherLower.has(lower)) {
      rows.push({ from: e.name, to, conflict: '与现有文件重名' })
      conflicts++
      continue
    }
    const dupWith = seen.get(lower)
    if (dupWith !== undefined) {
      rows.push({ from: e.name, to, conflict: `新名称重复（与 ${dupWith} 的结果相同）` })
      conflicts++
      continue
    }
    // 与批次内「保持不变」的同名旧文件撞车（大小写不敏感文件系统）
    if (entries.some((x) => x.name !== e.name && x.name.toLowerCase() === lower)) {
      rows.push({ from: e.name, to, conflict: '与现有文件重名' })
      conflicts++
      continue
    }
    seen.set(lower, e.name)
    rows.push({ from: e.name, to })
    ok++
  }
  return { rows, ok, conflicts }
}
