import { useSettingsStore } from '@/stores/settings-store'
import { DEFAULT_TERMINAL_SETTINGS, type HighlightRule } from '@/types'
import {
  HIGHLIGHT_COLORS,
  HIGHLIGHT_COLOR_IDS,
  moveHighlightRule,
  newHighlightRule,
  validateHighlightPattern
} from '@/lib/highlight-rules'

/**
 * 终端输出高亮规则编辑器（Xshell「突出显示」对标）。
 * 规则只存语义色，实际前景/背景由终端按亮暗主题映射，保证两套主题都可读。
 */
export function HighlightRulesEditor() {
  const terminal = useSettingsStore((s) => s.terminal)
  const updateTerminal = useSettingsStore((s) => s.updateTerminal)
  const rules = terminal.highlightRules

  const patchRule = (id: string, patch: Partial<HighlightRule>) => {
    updateTerminal({
      highlightRules: rules.map((r) => (r.id === id ? { ...r, ...patch } : r))
    })
  }

  const removeRule = (id: string) => {
    updateTerminal({ highlightRules: rules.filter((r) => r.id !== id) })
  }

  const moveRule = (id: string, delta: -1 | 1) => {
    updateTerminal({ highlightRules: moveHighlightRule(rules, id, delta) })
  }

  const addRule = () => {
    updateTerminal({ highlightRules: [...rules, newHighlightRule()] })
  }

  const restoreDefaults = () => {
    updateTerminal({
      highlightEnabled: true,
      highlightRules: DEFAULT_TERMINAL_SETTINGS.highlightRules.map((r) => ({ ...r }))
    })
  }

  return (
    <div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          marginBottom: 6
        }}
      >
        <div style={{ color: 'var(--text-2)', fontSize: 'var(--fs-sm)' }}>输出高亮</div>
        <button className="btn sm ghost" onClick={restoreDefaults}>
          恢复默认
        </button>
      </div>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
        <input
          type="checkbox"
          checked={terminal.highlightEnabled}
          onChange={(e) => updateTerminal({ highlightEnabled: e.target.checked })}
        />
        按关键字／正则高亮终端输出（仅本机显示，不改变远端内容）
      </label>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
        {rules.length === 0 && (
          <div
            style={{
              border: '1px dashed var(--line-strong)',
              borderRadius: 8,
              padding: '14px 12px',
              color: 'var(--text-2)',
              fontSize: 'var(--fs-md)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12
            }}
          >
            <span>还没有高亮规则。添加一条后，日志里的 error、失败等词会自动着色。</span>
            <button className="btn sm outline" onClick={addRule}>
              添加规则
            </button>
          </div>
        )}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            maxHeight: 196,
            overflowY: 'auto',
            paddingRight: 4
          }}
        >
        {rules.map((rule) => {
          const v = validateHighlightPattern(rule)
          return (
            <div
              key={rule.id}
              style={{
                border: '1px solid var(--line)',
                borderRadius: 8,
                padding: '6px 8px',
                display: 'flex',
                flexDirection: 'column',
                gap: 6
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="checkbox"
                  checked={rule.enabled}
                  aria-label="启用此高亮规则"
                  onChange={(e) => patchRule(rule.id, { enabled: e.target.checked })}
                />
                <input
                  aria-label="高亮关键字或正则"
                  className={!v.ok ? 'invalid' : ''}
                  style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-md)' }}
                  placeholder="关键字，例如 error"
                  value={rule.pattern}
                  onChange={(e) => patchRule(rule.id, { pattern: e.target.value })}
                />
                <button
                  className={`btn sm ${rule.regex ? 'primary' : 'ghost'}`}
                  title="按正则表达式匹配"
                  aria-pressed={rule.regex}
                  onClick={() => patchRule(rule.id, { regex: !rule.regex })}
                >
                  .*
                </button>
                <select
                  aria-label="高亮颜色"
                  style={{ width: 108 }}
                  value={rule.color}
                  onChange={(e) =>
                    patchRule(rule.id, { color: e.target.value as HighlightRule['color'] })
                  }
                >
                  {HIGHLIGHT_COLOR_IDS.map((c) => (
                    <option key={c} value={c}>
                      {HIGHLIGHT_COLORS[c].label}
                    </option>
                  ))}
                </select>
                <button
                  className="btn sm ghost"
                  title="上移（提高优先级）"
                  aria-label="上移此规则"
                  disabled={rules[0]?.id === rule.id}
                  onClick={() => moveRule(rule.id, -1)}
                  style={{ padding: '0 5px' }}
                >
                  ↑
                </button>
                <button
                  className="btn sm ghost"
                  title="下移（降低优先级）"
                  aria-label="下移此规则"
                  disabled={rules[rules.length - 1]?.id === rule.id}
                  onClick={() => moveRule(rule.id, 1)}
                  style={{ padding: '0 5px' }}
                >
                  ↓
                </button>
                <button
                  className="btn sm ghost"
                  title="删除此规则"
                  aria-label="删除此规则"
                  onClick={() => removeRule(rule.id)}
                  style={{ padding: '0 7px' }}
                >
                  ×
                </button>
              </div>
              {!v.ok && (
                <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--danger-text)' }}>{v.error}</div>
              )}
            </div>
          )
        })}
        </div>
        {rules.length > 0 && (
          <div>
            <button className="btn sm outline" onClick={addRule} disabled={rules.length >= 50}>
              添加规则
            </button>
            <span style={{ marginLeft: 8, fontSize: 'var(--fs-sm)', color: 'var(--text-2)' }}>
              首条命中的规则生效；正则不区分大小写
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
