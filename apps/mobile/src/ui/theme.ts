import { Platform } from 'react-native';

export type ColorScheme = 'light' | 'dark';
export type ThemeMode = 'system' | ColorScheme;

const light = {
  background: '#F3F5F7',
  surface: '#FFFFFF',
  surfaceAlt: '#F8FAFB',
  border: '#E4E7EC',
  text: '#101828',
  textMuted: '#667085',
  textSubtle: '#98A2B3',
  primary: '#0B7A64',
  primaryDark: '#075E4D',
  primarySoft: '#E6F4F0',
  primaryText: '#FFFFFF',
  onPrimaryMuted: '#D1FADF',
  accent: '#B54708',
  accentSoft: '#FEF6EE',
  danger: '#B42318',
  dangerBg: '#FEF3F2',
  dangerBorder: '#FECDCA',
  success: '#067647',
  successBg: '#ECFDF3',
  info: '#175CD3',
  infoBg: '#EFF8FF',
  badgeBg: '#F2F4F7',
};

const dark: typeof light = {
  background: '#0E1217',
  surface: '#171C23',
  surfaceAlt: '#1F252E',
  border: '#2C343F',
  text: '#F2F4F7',
  textMuted: '#A4AEBB',
  textSubtle: '#808B99',
  primary: '#34B392',
  primaryDark: '#27907A',
  primarySoft: '#123129',
  primaryText: '#06120F',
  onPrimaryMuted: '#0B3B30',
  accent: '#F79009',
  accentSoft: '#33240F',
  danger: '#F97066',
  dangerBg: '#3A1714',
  dangerBorder: '#7A2E28',
  success: '#47CD89',
  successBg: '#0F2E1F',
  info: '#53B1FD',
  infoBg: '#10243A',
  badgeBg: '#262D37',
};

/**
 * The current palette. It is one mutable object so every screen keeps using `colors.x`;
 * ThemeProvider swaps the values (applyScheme) and re-mounts the tree when the scheme changes.
 */
export const colors = { ...light };

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };
export const radius = { sm: 8, md: 12, lg: 16, pill: 999 };
export const font = { xs: 12, sm: 13, md: 15, lg: 17, xl: 22, xxl: 28 };

export const shadow = {
  shadowColor: '#101828',
  shadowOpacity: 0.06 as number,
  shadowRadius: 10,
  shadowOffset: { width: 0, height: 2 },
  elevation: 2,
};

/**
 * Text alignment for the start of an Arabic line.
 * Native (forcesRTL) flips 'left' to the right by itself; the web does not, so it needs 'right' explicitly.
 */
export const START: 'left' | 'right' = Platform.OS === 'web' ? 'right' : 'left';

let current: ColorScheme = 'light';
const listeners = new Set<() => void>();

export function currentScheme(): ColorScheme {
  return current;
}

/** Called before styles are rebuilt (e.g. StyleSheet objects created from `colors`). */
export function onSchemeChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Switches the palette in place. ThemeProvider re-mounts the app right after this. */
export function applyScheme(scheme: ColorScheme) {
  if (scheme === current) return;
  current = scheme;
  Object.assign(colors, scheme === 'dark' ? dark : light);
  shadow.shadowColor = scheme === 'dark' ? '#000000' : '#101828';
  shadow.shadowOpacity = scheme === 'dark' ? 0.3 : 0.06;
  listeners.forEach((l) => l());
}
