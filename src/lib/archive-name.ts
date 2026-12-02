export type ArchiveFormat = 'zip' | 'targz'

/** 由归档文件名判定格式；不支持返回 null */
export function archiveFormatOf(name: string): ArchiveFormat | null {
  const p = String(name || '').toLowerCase()
  if (p.endsWith('.zip')) return 'zip'
  if (p.endsWith('.tar.gz') || p.endsWith('.tgz') || p.endsWith('.tar')) return 'targz'
  return null
}

export function isArchiveName(name: string): boolean {
  return archiveFormatOf(name) !== null
}