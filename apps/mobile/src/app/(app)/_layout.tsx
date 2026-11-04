import { Redirect, Stack } from 'expo-router';
import { useAuth } from '@/lib/auth';
import { LoadingState } from '@/ui/components';
import { colors } from '@/ui/theme';

/** Everything under (app) requires a signed-in user. */
export default function AppLayout() {
  const { status } = useAuth();
  if (status === 'loading') return <LoadingState />;
  if (status === 'signedOut') return <Redirect href="/login" />;

  return (
    <Stack
      screenOptions={{
        headerTitleAlign: 'center',
        headerStyle: { backgroundColor: colors.surface },
        headerTintColor: colors.text,
        headerTitleStyle: { fontWeight: '700' },
        headerShadowVisible: false,
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="people/new" options={{ title: 'إضافة شخص', presentation: 'modal' }} />
      <Stack.Screen name="people/[id]" options={{ title: 'بيانات الشخص' }} />
      <Stack.Screen name="people/statement/[id]" options={{ title: 'كشف الحساب' }} />
      <Stack.Screen name="opening-balances" options={{ title: 'الأرصدة الافتتاحية' }} />
      <Stack.Screen name="collections/[personId]" options={{ title: 'تحصيل' }} />
      <Stack.Screen name="payments/[id]" options={{ title: 'الإيصال' }} />
      <Stack.Screen name="treasury" options={{ title: 'الخزينة' }} />
      <Stack.Screen name="spend" options={{ title: 'تسجيل صرف' }} />
      <Stack.Screen name="whatsapp" options={{ title: 'رسالة واتساب' }} />
      <Stack.Screen name="message-settings" options={{ title: 'إعدادات الرسالة' }} />
      <Stack.Screen name="change-password" options={{ title: 'تغيير كلمة السر' }} />
      <Stack.Screen name="backup" options={{ title: 'النسخ الاحتياطي' }} />
      <Stack.Screen name="reports" options={{ title: 'التقارير' }} />
      <Stack.Screen name="reports/arrears" options={{ title: 'المتأخرات' }} />
      <Stack.Screen name="reports/annual" options={{ title: 'التقرير السنوي' }} />
      <Stack.Screen name="reports/treasury" options={{ title: 'تقرير الخزينة' }} />
      <Stack.Screen name="reports/monthly/[id]" options={{ title: 'التقرير الشهري' }} />
      <Stack.Screen name="apartments/new" options={{ title: 'إضافة شقة', presentation: 'modal' }} />
      <Stack.Screen name="apartments/[id]" options={{ title: 'بيانات الشقة' }} />
      <Stack.Screen name="apartments/late-join/[id]" options={{ title: 'مراجعة بنود الشهر' }} />
      <Stack.Screen name="apartments/bulk" options={{ title: 'إضافة أدوار وشقق', presentation: 'modal' }} />
      <Stack.Screen name="months/[id]" options={{ title: 'الشهر المحاسبي' }} />
      <Stack.Screen name="months/close/[id]" options={{ title: 'قفل الشهر' }} />
      <Stack.Screen name="months/closure/[id]" options={{ title: 'ملخص القفل' }} />
      <Stack.Screen name="expenses/new" options={{ title: 'مصروف متغير جديد', presentation: 'modal' }} />
      <Stack.Screen name="expenses/[id]" options={{ title: 'المصروف' }} />
      <Stack.Screen name="expenses/edit/[id]" options={{ title: 'تعديل المصروف' }} />
      <Stack.Screen name="templates" options={{ title: 'المصروفات المتكررة' }} />
      <Stack.Screen name="templates/new" options={{ title: 'مصروف متكرر جديد', presentation: 'modal' }} />
      <Stack.Screen name="templates/[id]" options={{ title: 'تعديل مصروف متكرر' }} />
    </Stack>
  );
}
