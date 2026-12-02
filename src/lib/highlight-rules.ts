import type { HighlightColor, HighlightRule } from '@/types'

/**
 * 高亮语义色板。终端既有深色/浅色主题，直接写死一种前景色会在另一主题下
 * 失去对比；因此规则只存语义色，渲染时按当前主题取实际 fg/bg。
 */
export const HIGHLIGHT_COLORS: Record<
  HighlightColor,
  { label: string; dark: { fg: string; bg: string }; light: { fg: string; bg: string } }
> = {
  red: {
    label: '红（错误）',
    dark: { fg: '#ffb3bb', bg: '#3b161b' },
    light: { fg: '#a11d2b', bg: '#ffe3e3' }
  },
  amber: {
    label: '琥珀（警告）',
    dark: { fg: '#ffd28a', bg: '#3a2a12' },
    light: { fg: '#8a4b00', bg: '#fff1d6' }
  },
  green: {
    label: '绿（成功）',
    dark: { fg: '#8ff0b5', bg: '#12301f' },
    light: { fg: '#166534', bg: '#dcfce7' }
  },
  blue: {
    label: '蓝（信息）',
    dark: { fg: '#a9cfff', bg: '#132a45' },
    light: { fg: '#1d4ed8', bg: '#dbeafe' }
  },
  purple: {
    label: '紫（标记）',
    dark: { fg: '#d6b8ff', bg: '#2a1c3f' },
    light: { fg: '#6b21a8', bg: '#f3e8ff' }
  },
  cyan: {
    label: '青（链路）',
    dark: { fg: '#9ceef2', bg: '#103033' },
    light: { fg: '#115e59', bg: '#ccfbf1' }
  }
}

export const HIGHLIGHT_COLOR_IDS = Object.keys(HIGHLIGHT_COLORS) as HighlightColor[]

export interface CompiledHighlightRule {
  rule: HighlightRule
  re: RegExp
}

export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 校验单条规则；空关键字与非法正则都返回可执行的中文提示。 */
export function validateHighlightPattern(rule: Pick<HighlightRule, 'pattern' | 'regex'>):
  | { ok: true }
  | { ok: false; error: string } {
  const pattern = rule.pattern.trim()
  if (!pattern) return { ok: false, error: '关键字不能为空' }
  if (pattern.length > 240) return { ok: false, error: '关键字最多 240 个字符' }
  if (!rule.regex) return { ok: true }
  try {
    new RegExp(pattern, 'i')
    return { ok: true }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { ok: false, error: `正则无效：${msg}` }
  }
}

/** 编译启用中的规则；非法正则自动跳过，不让一条坏规则拖垮整个终端。 */
export function compileHighlightRules(rules: HighlightRule[], enabled = true): CompiledHighlightRule[] {
  if (!enabled) return []
  const out: CompiledHighlightRule[] = []
  for (const rule of rules) {
    if (!rule.enabled || !rule.pattern.trim()) continue
    try {
      out.push({
        rule,
        re: new RegExp(rule.regex ? rule.pattern : escapeRegex(rule.pattern), 'i')
      })
    } catch {
      /* 坏正则跳过，设置页另有行内提示 */
    }
  }
  return out
}

/** 首条命中生效，避免同一行被多个背景色反复覆盖。 */
export function matchHighlightRule(
  text: string,
  rules: CompiledHighlightRule[]
): CompiledHighlightRule | null {
  if (!text) return null
  for (const r of rules) {
    r.re.lastIndex = 0
    if (r.re.test(text)) return r
  }
  return null
}

export function newHighlightRule(partial: Partial<HighlightRule> = {}): HighlightRule {
  return {
    id: `hl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    pattern: '',
    color: 'red',
    regex: false,
    enabled: true,
    ...partial
  }
}

/** 规则顺序即优先级：上移/下移保持其余项顺序不变，越界时原样返回。 */
export function moveHighlightRule(rules: HighlightRule[], id: string, delta: -1 | 1): HighlightRule[] {
  const from = rules.findIndex((r) => r.id === id)
  if (from < 0) return rules
  const to = from + delta
  if (to < 0 || to >= rules.length) return rules
  const next = rules.slice()
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

/** 持久化数据清洗：兼容旧配置缺失字段，拒绝非法颜色/超长规则。 */
export function sanitizeHighlightRules(value: unknown): HighlightRule[] {
  if (!Array.isArray(value)) return []
  const out: HighlightRule[] = []
  const seen = new Set<string>()
  for (const item of value.slice(0, 50)) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id.trim() : ''
    const pattern = typeof rec.pattern === 'string' ? rec.pattern.trim().slice(0, 240) : ''
    if (!id || !pattern || seen.has(id)) continue
    if (!HIGHLIGHT_COLOR_IDS.includes(rec.color as HighlightColor)) continue
    seen.add(id)
    out.push({
      id,
      pattern,
      color: rec.color as HighlightColor,
      regex: rec.regex === true,
      enabled: rec.enabled !== false
    })
  }
  return out
}
