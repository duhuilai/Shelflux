/**
 * Normalize remote file timestamps to epoch seconds.
 *
 * The SFTP protocol reports seconds, while a few servers, compatibility
 * adapters and older callers expose milliseconds.  Treat clearly
 * millisecond-sized values as milliseconds so sync comparisons never divide
 * genuine epoch seconds by 1000.
 */
const MILLISECOND_THRESHOLD = 100_000_000_000

export function normalizeRemoteMtime(value: unknown): number | undefined {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return undefined
  return Math.floor(n >= MILLISECOND_THRESHOLD ? n / 1000 : n)
}

export function remoteMtimeSeconds(value: unknown): number {
  return normalizeRemoteMtime(value) ?? 0
}
