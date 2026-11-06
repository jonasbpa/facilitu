import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Linking, Platform } from 'react-native';

import { apiClient } from './api';

/**
 * Exports come from authenticated URLs. The web lets the browser download them; here the file is
 * fetched with the session's headers and handed to the system share sheet.
 */
export async function downloadAndShare(url: string, fileName: string): Promise<void> {
  if (Platform.OS === 'web') {
    await Linking.openURL(url);
    return;
  }
  // Refreshes an expired access token first: the download itself cannot retry after a 401.
  await apiClient.getMe();
  const target = new File(Paths.cache, fileName);
  if (target.exists) target.delete();
  const file = await File.downloadFileAsync(url, target, {
    headers: apiClient.sessionHeaders(),
  });
  await Sharing.shareAsync(file.uri);
}
