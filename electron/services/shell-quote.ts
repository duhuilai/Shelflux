/**
 * POSIX shell 单引号转义：单引号内除 ' 外一切字符（含 $、反引号、\）均保持字面量，
 * 是唯一能安全包裹任意远端路径/主机名的方式。JSON.stringify 的双引号仍会展开 $。
 */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}