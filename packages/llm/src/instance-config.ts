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
