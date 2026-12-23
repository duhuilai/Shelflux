export type VersionTuple = [number, number, number]

/** 将发布标签解析成 SemVer 三元组；发布名 0.01 与包内版本 0.1.0 等价。 */
export function parseReleaseVersion(raw: string): VersionTuple | null {
  if (typeof raw !== 'string') return null
  const token = raw.trim().replace(/^v/i, '')
  if (!/^\d+(?:\.\d+){1,2}$/.test(token)) return null
  const parts = token.split('.').map((part) => Number(part))
  if (parts.some((n) => !Number.isSafeInteger(n) || n < 0)) return null
  return [parts[0], parts[1], parts[2] ?? 0]
}

/** 将内部 SemVer 映射为公开版本名，例如 0.2.0 → 0.02。 */
export function versionToDisplay(raw: string): string {
  const token = String(raw || '').trim().replace(/^v/i, '')
  const parsed = parseReleaseVersion(token)
  if (parsed && parsed[0] === 0) {
    const minor = String(parsed[1]).padStart(2, '0')
    return parsed[2] === 0 ? `0.${minor}` : `0.${minor}.${parsed[2]}`
  }
  return token
}

export function compareVersionTuples(a: VersionTuple, b: VersionTuple): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return 1
    if (a[i] < b[i]) return -1
  }
  return 0
}

export function isNewerRelease(latestTag: string, currentVersion: string): boolean {
  const latest = parseReleaseVersion(latestTag)
  const current = parseReleaseVersion(currentVersion)
  if (!latest || !current) return false
  return compareVersionTuples(latest, current) > 0
}
