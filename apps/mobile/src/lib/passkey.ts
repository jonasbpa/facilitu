import type { LoginResponse, Passkey as PasskeyInfo } from '@facilitu/contracts';
import { Platform } from 'react-native';
import { Passkey, type PasskeyCreateRequest, type PasskeyGetRequest } from 'react-native-passkey';

import { apiClient } from '@/lib/api';

/**
 * Passkeys through Android's Credential Manager (react-native-passkey). The server's options
 * are standard WebAuthn JSON, which is what the native module takes. Android only accepts them
 * once the site's assetlinks.json names this app (apps/mobile/README.md).
 */
export function passkeysSupported(): boolean {
  try {
    return Platform.OS !== 'web' && Passkey.isSupported();
  } catch {
    return false;
  }
}

/** The person closed the system sheet. */
export function passkeyCancelled(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'error' in error &&
    error.error === 'UserCancelled'
  );
}

export async function signInWithPasskey(): Promise<LoginResponse> {
  const options = await apiClient.passkeyLoginOptions();
  const result = await Passkey.get(options as unknown as PasskeyGetRequest);
  return apiClient.passkeyLogin({
    ...result,
    rawId: result.rawId ?? result.id,
    type: 'public-key',
    clientExtensionResults: result.clientExtensionResults ?? {},
  });
}

export async function createPasskey(): Promise<PasskeyInfo[]> {
  const options = await apiClient.passkeyRegistrationOptions();
  const result = await Passkey.create(options as unknown as PasskeyCreateRequest);
  const name = `${Platform.OS === 'android' ? 'Android' : 'iPhone'} (${String(Platform.Version)})`;
  return apiClient.registerPasskey(
    {
      ...result,
      type: 'public-key',
      clientExtensionResults: result.clientExtensionResults ?? {},
    },
    name,
  );
}
