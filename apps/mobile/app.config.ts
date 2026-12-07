import type { ExpoConfig } from 'expo/config';

const { APP_HOST, ANDROID_PACKAGE, IOS_BUNDLE_IDENTIFIER, EAS_PROJECT_ID, GOOGLE_SERVICES_JSON } =
  process.env;
const apiUrl = new URL(
  process.env.EXPO_PUBLIC_API_URL || (APP_HOST ? `https://${APP_HOST}` : 'http://localhost:5173'),
);
const linkHost = APP_HOST || (apiUrl.protocol === 'https:' ? apiUrl.hostname : undefined);
const bundleIdentifier = IOS_BUNDLE_IDENTIFIER || ANDROID_PACKAGE;

/** Static app identity. `apiUrl` is read at runtime through `expo-constants`. */
const config: ExpoConfig = {
  name: 'Facilitu',
  slug: 'facilitu',
  scheme: 'facilitu',
  version: '0.1.0',
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'automatic',
  android: {
    ...(ANDROID_PACKAGE ? { package: ANDROID_PACKAGE } : {}),
    versionCode: 1,
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      monochromeImage: './assets/adaptive-icon.png',
      backgroundColor: '#0b6b4f',
    },
    // Links in emails open the app once the host serves assetlinks.json (apps/mobile/README.md).
    ...(linkHost
      ? {
          intentFilters: [
            {
              action: 'VIEW',
              autoVerify: true,
              category: ['BROWSABLE', 'DEFAULT'],
              data: [
                { scheme: 'https', host: linkHost, pathPrefix: '/invite/' },
                { scheme: 'https', host: linkHost, path: '/reset-password' },
                { scheme: 'https', host: linkHost, path: '/verify-email' },
                { scheme: 'https', host: linkHost, path: '/confirm-email' },
              ],
            },
          ],
        }
      : {}),
    ...(GOOGLE_SERVICES_JSON ? { googleServicesFile: GOOGLE_SERVICES_JSON } : {}),
  },
  ios: {
    ...(bundleIdentifier ? { bundleIdentifier } : {}),
    supportsTablet: false,
  },
  web: { bundler: 'metro', output: 'single' },
  plugins: [
    './plugins/ipv4-first.cjs',
    'expo-router',
    'expo-font',
    'expo-secure-store',
    ['expo-notifications', { icon: './assets/notification-icon.png', color: '#0b6b4f' }],
    [
      'expo-splash-screen',
      {
        image: './assets/splash-icon.png',
        imageWidth: 96,
        backgroundColor: '#f4f7f3',
        dark: { image: './assets/splash-icon.png', backgroundColor: '#0f1a15' },
      },
    ],
  ],
  extra: {
    apiUrl: apiUrl.origin,
    ...(EAS_PROJECT_ID ? { eas: { projectId: EAS_PROJECT_ID } } : {}),
  },
};

export default config;
