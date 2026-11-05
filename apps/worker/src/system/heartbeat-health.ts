/** Healthy while the last heartbeat is younger than two intervals plus a grace period. */
export function isHeartbeatFresh(lastBeatAt: number, now: number, intervalMs: number): boolean {
  return now - lastBeatAt <= intervalMs * 2 + 30_000;
}
