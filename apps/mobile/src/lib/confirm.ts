import { Alert, Platform } from 'react-native';

/** Asks before a destructive step. The browser preview has no native alert. */
export function confirmAction(title: string, message: string, confirm: string, cancel: string) {
  return new Promise<boolean>((resolve) => {
    if (Platform.OS === 'web') {
      resolve(
        window.confirm(`${title}

${message}`),
      );
      return;
    }
    Alert.alert(title, message, [
      { text: cancel, style: 'cancel', onPress: () => resolve(false) },
      { text: confirm, style: 'destructive', onPress: () => resolve(true) },
    ]);
  });
}
