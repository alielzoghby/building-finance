import { DarkTheme, DefaultTheme, ThemeProvider as NavigationThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform, useColorScheme, View } from 'react-native';
import { secureStorage } from '@/lib/secure-storage';
import { applyScheme, colors, type ColorScheme, type ThemeMode } from './theme';

const MODE_KEY = 'bfm.themeMode';

interface ThemeState {
  mode: ThemeMode;
  scheme: ColorScheme;
  setMode: (mode: ThemeMode) => void;
}

const ThemeContext = createContext<ThemeState>({ mode: 'system', scheme: 'light', setMode: () => {} });

export const useTheme = () => useContext(ThemeContext);

/**
 * Light / dark theme (approved 2026-11-04): the user picks "system" (default), "light" or "dark" in More;
 * the choice is saved on the device. Switching re-mounts the screens so every `colors.x` is read again.
 */
export function AppThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const [mode, setModeState] = useState<ThemeMode | null>(null);

  useEffect(() => {
    secureStorage
      .get(MODE_KEY)
      .then((v) => setModeState(v === 'light' || v === 'dark' ? v : 'system'))
      .catch(() => setModeState('system'));
  }, []);

  const scheme: ColorScheme = mode === 'light' || mode === 'dark' ? mode : system === 'dark' ? 'dark' : 'light';
  // Swap the palette before the children render with it.
  applyScheme(scheme);

  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.documentElement.style.colorScheme = scheme;
      document.body.style.backgroundColor = colors.background;
    }
  }, [scheme]);

  const value = useMemo<ThemeState>(
    () => ({
      mode: mode ?? 'system',
      scheme,
      setMode: (m) => {
        setModeState(m);
        void secureStorage.set(MODE_KEY, m).catch(() => {});
      },
    }),
    [mode, scheme],
  );

  if (mode === null) return <View style={{ flex: 1, backgroundColor: colors.background }} />;

  const nav = scheme === 'dark' ? DarkTheme : DefaultTheme;
  return (
    <ThemeContext.Provider value={value}>
      <NavigationThemeProvider
        value={{ ...nav, colors: { ...nav.colors, background: colors.background, card: colors.surface, text: colors.text, border: colors.border, primary: colors.primary } }}
      >
        <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
        <View key={scheme} style={{ flex: 1, backgroundColor: colors.background }}>
          {children}
        </View>
      </NavigationThemeProvider>
    </ThemeContext.Provider>
  );
}
