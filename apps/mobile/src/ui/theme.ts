import { Platform } from 'react-native';

export const colors = {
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
  accent: '#B54708',
  accentSoft: '#FEF6EE',
  danger: '#B42318',
  dangerBg: '#FEF3F2',
  success: '#067647',
  successBg: '#ECFDF3',
  info: '#175CD3',
  infoBg: '#EFF8FF',
  badgeBg: '#F2F4F7',
};

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };
export const radius = { sm: 8, md: 12, lg: 16, pill: 999 };
export const font = { xs: 12, sm: 13, md: 15, lg: 17, xl: 22, xxl: 28 };

export const shadow = {
  shadowColor: '#101828',
  shadowOpacity: 0.06,
  shadowRadius: 10,
  shadowOffset: { width: 0, height: 2 },
  elevation: 2,
};

/**
 * Text alignment for the start of an Arabic line.
 * Native (forcesRTL) flips 'left' to the right by itself; the web does not, so it needs 'right' explicitly.
 */
export const START: 'left' | 'right' = Platform.OS === 'web' ? 'right' : 'left';
