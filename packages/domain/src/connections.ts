export type ConnectionStatus =
  | 'UPDATED'
  | 'UPDATING'
  | 'PENDING'
  | 'OUTDATED'
  | 'WAITING_USER_INPUT'
  | 'LOGIN_ERROR'
  | 'ERROR'
  | 'DELETED';

/** MeuPluggy consent lasts one year; warn this many days before it ends (docs/architecture.md). */
export const CONSENT_WARNING_DAYS = 30;

/**
 * Whether a connection needs the household's attention: `danger` when it stopped syncing,
 * `warning` when its consent ends soon, null when all is well.
 */
export function connectionAttention(
  connection: { status: ConnectionStatus; consentExpiresAt: string | null },
  now = Date.now(),
): 'danger' | 'warning' | null {
  if (connection.status === 'LOGIN_ERROR' || connection.status === 'ERROR') return 'danger';
  if (connection.consentExpiresAt) {
    const daysLeft = (Date.parse(connection.consentExpiresAt) - now) / 86_400_000;
    if (daysLeft <= CONSENT_WARNING_DAYS) return 'warning';
  }
  return null;
}

export type StatusTone = 'neutral' | 'positive' | 'warning' | 'danger' | 'brand';

export function connectionTone(status: ConnectionStatus): StatusTone {
  switch (status) {
    case 'UPDATED':
      return 'positive';
    case 'UPDATING':
    case 'PENDING':
      return 'brand';
    case 'OUTDATED':
    case 'WAITING_USER_INPUT':
      return 'warning';
    case 'LOGIN_ERROR':
    case 'ERROR':
      return 'danger';
    case 'DELETED':
      return 'neutral';
  }
}
