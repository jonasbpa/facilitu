import type { ExpoConfig } from 'expo/config';

/** Not a secret: it names the project on EAS and goes inside the app. */
const EAS_PROJECT_ID = '2cde6a74-cbf8-4295-ba82-b3e4fa24b590';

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
    package: 'dev.jonasbpa.facilitu',
    versionCode: 1,
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      monochromeImage: './assets/adaptive-icon.png',
      backgroundColor: '#0b6b4f',
    },
    // Links in emails open the app once the host serves assetlinks.json (apps/mobile/README.md).
    intentFilters: [
      {
        action: 'VIEW',
        autoVerify: true,
        category: ['BROWSABLE', 'DEFAULT'],
        data: [
          { scheme: 'https', host: 'facilitu.jonasbpa.dev', pathPrefix: '/invite/' },
          { scheme: 'https', host: 'facilitu.jonasbpa.dev', path: '/reset-password' },
          { scheme: 'https', host: 'facilitu.jonasbpa.dev', path: '/verify-email' },
          { scheme: 'https', host: 'facilitu.jonasbpa.dev', path: '/confirm-email' },
        ],
      },
    ],
    ...(process.env.GOOGLE_SERVICES_JSON
      ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON }
      : {}),
  },
  ios: {
    bundleIdentifier: 'dev.jonasbpa.facilitu',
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
    apiUrl: process.env.EXPO_PUBLIC_API_URL ?? 'https://facilitu.jonasbpa.dev',
    eas: { projectId: EAS_PROJECT_ID },
  },
};

export default config;
