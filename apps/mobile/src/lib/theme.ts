import { type NativeTheme, nativeThemes } from '@facilitu/tokens';
import { useColorScheme } from 'react-native';

export type Colors = NativeTheme['colors'];
export type ColorName = keyof Colors;

/** Light or dark tokens, following the system setting. */
export function useTheme(): NativeTheme {
  return useColorScheme() === 'dark' ? nativeThemes.dark : nativeThemes.light;
}

/** Faces loaded in the root layout. React Native picks a face by name, not by weight. */
export const faces = {
  regular: 'IBMPlexSans_400Regular',
  medium: 'IBMPlexSans_500Medium',
  semibold: 'IBMPlexSans_600SemiBold',
  displayTitle: 'BricolageGrotesque_600SemiBold',
  displayBold: 'BricolageGrotesque_700Bold',
} as const;

/** The six category colors in fixed order (tokens cat-1 to cat-6). */
export const categoryColors = ['cat1', 'cat2', 'cat3', 'cat4', 'cat5', 'cat6'] as const;
