import { router } from 'expo-router';
import { SetupCard } from '@/features/setup/SetupCard';
import { useAuth, usePermissions } from '@/lib/auth';
import { Avatar, Body, Button, Card, IconCircle, ListRow, Screen, SectionTitle, Segmented } from '@/ui/components';
import { useTheme } from '@/ui/ThemeProvider';
import { LateJoinSetting } from '@/features/people/LateJoinSetting';
import type { ThemeMode } from '@/ui/theme';
import { View } from 'react-native';

const roleLabels = { ADMIN: 'مدير', ACCOUNTANT: 'محاسب', VIEWER: 'مشاهد' } as const;

export default function MoreScreen() {
  const { user, logout } = useAuth();
  const { isAdmin } = usePermissions();
  const theme = useTheme();
  return (
    <Screen>
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Avatar name={user?.fullName ?? '?'} size={52} />
          <View style={{ flex: 1, gap: 2 }}>
            <SectionTitle>{user?.fullName}</SectionTitle>
            <Body muted>
              {user?.email} · {user ? roleLabels[user.role] : ''}
            </Body>
          </View>
        </View>
      </Card>

      <ListRow left={<IconCircle icon="wallet-outline" />} title="الخزينة" subtitle="الأرصدة ودفتر الحركات والتحويلات" onPress={() => router.push('/treasury')} />
      <ListRow left={<IconCircle icon="bar-chart-outline" />} title="التقارير" subtitle="الشهري والسنوي والخزينة والمتأخرات" onPress={() => router.push('/reports')} />
      <ListRow left={<IconCircle icon="logo-whatsapp" />} title="رسالة واتساب الشهرية" subtitle="ملخص المصاريف والمطلوب من كل شقة" onPress={() => router.push('/whatsapp')} />
      <ListRow left={<IconCircle icon="repeat-outline" />} title="المصروفات المتكررة" subtitle="النظافة والكهرباء والبواب…" onPress={() => router.push('/templates')} />

      <SectionTitle>الإعدادات</SectionTitle>
      <Card>
        <Body muted>شكل الأبلكيشن</Body>
        <Segmented<ThemeMode>
          value={theme.mode}
          onChange={theme.setMode}
          options={[
            { value: 'system', label: 'زي الموبايل' },
            { value: 'light', label: 'فاتح' },
            { value: 'dark', label: 'غامق' },
          ]}
        />
      </Card>
      <SetupCard />
      <ListRow left={<IconCircle icon="chatbubble-ellipses-outline" />} title="إعدادات رسالة واتساب" subtitle="التحية وشكل كل بند (مثلاً المياه 70 ثابت)" onPress={() => router.push('/message-settings')} />
      <ListRow left={<IconCircle icon="time-outline" />} title="الأرصدة الافتتاحية" subtitle="مديونيات السكان من قبل النظام" onPress={() => router.push('/opening-balances')} />

      {isAdmin ? <LateJoinSetting /> : null}
      {isAdmin ? (
        <ListRow left={<IconCircle icon="cloud-download-outline" />} title="النسخ الاحتياطي" subtitle="تنزيل نسخة من كل البيانات" onPress={() => router.push('/backup')} />
      ) : null}
      <ListRow left={<IconCircle icon="key-outline" />} title="تغيير كلمة السر" onPress={() => router.push('/change-password')} />

      <Button title="تسجيل الخروج" icon="log-out-outline" variant="ghost" onPress={() => logout()} />
    </Screen>
  );
}
