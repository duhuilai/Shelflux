import { useEffect, useState } from 'react'
import { useDialogStore, formatPermissions, formatTime } from '@/stores/dialog-store'
import { formatBytes } from '@/lib/path'

export function DialogHost() {
  const { confirm, prompt, overwrite, properties, closeConfirm, closePrompt, closeOverwrite, closeProperties } =
    useDialogStore()
  const [promptValue, setPromptValue] = useState('')

  useEffect(() => {
    if (prompt) setPromptValue(prompt.defaultValue ?? '')
  }, [prompt])

  return (
    <>
      {confirm && (
        <div className="modal-overlay" onClick={() => closeConfirm(false)}>
          <div className="modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">{confirm.title}</div>
            <div className="modal-body" style={{ whiteSpace: 'pre-wrap', userSelect: 'text' }}>
              {confirm.message}
            </div>
            <div className="modal-footer">
              <div className="spacer" />
              <button className="btn" onClick={() => closeConfirm(false)}>
                {confirm.cancelText || '取消'}
              </button>
              <button className={`btn ${confirm.danger ? 'danger' : 'primary'}`} onClick={() => closeConfirm(true)}>
                {confirm.confirmText || '确定'}
              </button>
            </div>
          </div>
        </div>
      )}

      {prompt && (
        <div className="modal-overlay" onClick={() => closePrompt(null)}>
          <div className="modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">{prompt.title}</div>
            <div className="modal-body">
              {prompt.message && <p style={{ marginBottom: 10, color: 'var(--text-2)' }}>{prompt.message}</p>}
              <input
                autoFocus
                style={{ width: '100%' }}
                value={promptValue}
                placeholder={prompt.placeholder}
                onChange={(e) => setPromptValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') closePrompt(promptValue)
                  if (e.key === 'Escape') closePrompt(null)
                }}
              />
            </div>
            <div className="modal-footer">
              <div className="spacer" />
              <button className="btn" onClick={() => closePrompt(null)}>
                {prompt.cancelText || '取消'}
              </button>
              <button className="btn primary" onClick={() => closePrompt(promptValue)}>
                {prompt.confirmText || '确定'}
              </button>
            </div>
          </div>
        </div>
      )}

      {overwrite && (
        <div className="modal-overlay" onClick={() => closeOverwrite('skip')}>
          <div className="modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">{overwrite.title}</div>
            <div className="modal-body">{overwrite.message}</div>
            <div className="modal-footer">
              <div className="spacer" />
              <button className="btn" onClick={() => closeOverwrite('skip')}>
                跳过
              </button>
              <button className="btn" onClick={() => closeOverwrite('rename')}>
                重命名
              </button>
              <button className="btn primary" autoFocus onClick={() => closeOverwrite('overwrite')}>
                覆盖
              </button>
            </div>
          </div>
        </div>
      )}

      {properties && (
        <div className="modal-overlay" onClick={closeProperties}>
          <div className="modal" style={{ width: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">属性</div>
            <div className="modal-body" style={{ userSelect: 'text' }}>
              <PropRow label="名称" value={properties.name} />
              <PropRow label="路径" value={properties.path} mono />
              <PropRow label="类型" value={properties.kind} />
              <PropRow label="大小" value={formatBytes(properties.size)} />
              <PropRow label="权限" value={formatPermissions(properties.permissions)} mono />
              <PropRow label="属主/组" value={`${properties.uid ?? '?'} / ${properties.gid ?? '?'}`} mono />
              <PropRow label="修改时间" value={formatTime(properties.modified)} />
              {properties.linkTarget && <PropRow label="链接目标" value={properties.linkTarget} mono />}
            </div>
            <div className="modal-footer">
              <div className="spacer" />
              <button className="btn primary" onClick={closeProperties}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

function PropRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div style={{ display: 'flex', gap: 12, padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
      <div style={{ width: 80, color: 'var(--text-2)', flexShrink: 0 }}>{label}</div>
      <div style={{ flex: 1, wordBreak: 'break-all', fontFamily: mono ? 'var(--font-mono)' : undefined }}>{value}</div>
    </div>
  )
}
