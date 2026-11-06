import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/**
 * Small values kept on the device. Native goes to the Keychain or Keystore. The browser preview
 * (development only) has neither, so it falls back to localStorage.
 */
const web = Platform.OS === 'web';

export async function readItem(key: string): Promise<string | null> {
  if (web) return localStorage.getItem(key);
  return SecureStore.getItemAsync(key);
}

export async function writeItem(key: string, value: string | null): Promise<void> {
  if (web) {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return;
  }
  if (value === null) await SecureStore.deleteItemAsync(key);
  else await SecureStore.setItemAsync(key, value);
}
