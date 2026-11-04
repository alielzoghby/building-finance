import { Stack } from 'expo-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { Platform, View } from 'react-native';
import { ApiError } from '@/lib/errors';
import { AuthProvider } from '@/lib/auth';
import { AppThemeProvider } from '@/ui/ThemeProvider';

export default function RootLayout() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            // Do not retry client errors (403/404/422); retry network/server errors twice.
            retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
          },
        },
      }),
  );

  return (
    // Native RTL comes from `forcesRTL` in app.json; the web build needs dir="rtl".
    <View style={{ flex: 1 }} {...(Platform.OS === 'web' ? { dir: 'rtl', lang: 'ar' } : {})}>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <AppThemeProvider>
            <Stack screenOptions={{ headerShown: false }} />
          </AppThemeProvider>
        </AuthProvider>
      </QueryClientProvider>
    </View>
  );
}
