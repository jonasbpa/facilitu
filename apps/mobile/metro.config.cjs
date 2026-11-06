const { getDefaultConfig } = require('expo/metro-config');

/** Expo configures the pnpm workspace by itself (watch folders, symlinks, `exports` maps). */
module.exports = getDefaultConfig(__dirname);
