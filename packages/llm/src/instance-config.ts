import { openSecret, sealSecret } from './secrets.js';

export interface PluggyCredentials {
  clientId: string;
  clientSecret: string;
  webhookSecret?: string;
}

export interface ResendCredentials {
  apiKey: string;
  from: string;
}

interface InstanceCredentials {
  pluggy: PluggyCredentials;
  resend: ResendCredentials;
}

export function sealInstanceConfig<K extends keyof InstanceCredentials>(
  field: K,
  value: InstanceCredentials[K],
  key: string,
): string {
  return sealSecret(JSON.stringify(value), key, `instance:${field}`);
}

/** Waits between reads of a saved configuration when the database fails for a moment. */
const READ_AGAIN_MS = [250, 1_000, 2_000];

/**
 * Reads a sealed configuration, again if that fails. Undefined after the last try, which means the
 * server configuration. Repeat only this read, never the call to a provider that follows it.
 */
export async function readInstanceConfig(
  read: () => Promise<string | null | undefined>,
  onUnavailable: () => void,
): Promise<string | null | undefined> {
  for (const wait of [...READ_AGAIN_MS, null]) {
    try {
      return await read();
    } catch {
      if (wait !== null) await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  onUnavailable();
  return undefined;
}

export function resolveInstanceConfig<K extends keyof InstanceCredentials>(
  field: K,
  sealed: string | null | undefined,
  key: string | undefined,
  envCredentials?: InstanceCredentials[K],
) {
  if (sealed === null || sealed === undefined) {
    return {
      source: envCredentials ? ('environment' as const) : ('unset' as const),
      value: envCredentials,
    };
  }
  if (key) {
    try {
      const value = JSON.parse(
        openSecret(sealed, key, `instance:${field}`),
      ) as InstanceCredentials[K];
      return { source: 'saved' as const, value };
    } catch {
      // Saved configuration must be replaced after loss of the sealing key.
    }
  }
  return { source: 'unreadable' as const, value: undefined };
}
