/**
 * Terminal search helpers — pure functions over a minimal buffer interface so
 * they can be unit tested without xterm. The buffer shape matches
 * `Terminal.buffer.active` (IBuffer).
 */
export interface SearchBufferLine {
  translateToString(trimRight?: boolean): string
  isWrapped: boolean
}

export interface SearchBuffer {
  length: number
  getLine(index: number): SearchBufferLine | undefined
}

export interface SearchFlags {
  caseSensitive: boolean
  regex: boolean
}

export type SearchRegexResult = { ok: true; re: RegExp } | { ok: false; error: string }

/** Escape a literal query for regex use (addon does the same internally). */
export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function buildSearchRegex(query: string, flags: SearchFlags): SearchRegexResult {
  if (!query) return { ok: false, error: '空搜索词' }
  try {
    const source = flags.regex ? query : escapeRegExp(query)
    return { ok: true, re: new RegExp(source, flags.caseSensitive ? 'g' : 'gi') }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** Iterate logical lines (wrapped rows joined) of a terminal buffer. */
export function logicalLines(buffer: SearchBuffer): string[] {
  const out: string[] = []
  let current = ''
  let started = false
  for (let i = 0; i < buffer.length; i++) {
    const line = buffer.getLine(i)
    if (!line) continue
    const text = line.translateToString(true)
    if (!started) {
      current = text
      started = true
    } else if (line.isWrapped) {
      current += text
    } else {
      out.push(current)
      current = text
    }
  }
  if (started) out.push(current)
  return out
}

/**
 * Count regex matches across the whole scrollback. Guarded against
 * zero-length matches (e.g. `a*`) so the loop always advances.
 */
export function countBufferMatches(buffer: SearchBuffer, re: RegExp): number {
  let total = 0
  for (const line of logicalLines(buffer)) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(line)) !== null) {
      total++
      if (m[0].length === 0) re.lastIndex++
      if (re.lastIndex > line.length) break
    }
  }
  return total
}

/** Serialize the full scrollback to plain text (wrapped lines joined). */
export function serializeScrollback(buffer: SearchBuffer): string {
  const lines = logicalLines(buffer)
  // drop trailing empty lines
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop()
  return lines.join('\n') + (lines.length ? '\n' : '')
}