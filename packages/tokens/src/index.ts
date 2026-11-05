export {
  colors,
  fonts,
  nativeThemes,
  radius,
  shadows,
  space,
  typography,
} from './generated/tokens.js';
export type { ThemeName } from './generator.js';

import type { colors, nativeThemes } from './generated/tokens.js';

export type ColorToken = keyof (typeof colors)['light'];
export type NativeTheme = (typeof nativeThemes)[keyof typeof nativeThemes];
