import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking, Platform, Share, TextInput } from 'react-native';
import { useMonths } from '@/features/expenses/api';
import { useMonthlyMessage } from '@/features/reports/api';
import { usePermissions } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { monthLabel, today } from '@/lib/format';
import { Banner, Body, Button, Card, Choices, EmptyState, ErrorState, LoadingState, Screen, SectionTitle } from '@/ui/components';
import { colors, font, radius, spacing, START } from '@/ui/theme';

/** Monthly summary as a WhatsApp-ready text (spending of last month + what each apartment owes this month). */
export default function WhatsAppMessageScreen() {
  const { canOperate } = usePermissions();
  const months = useMonths();
  const regular = (months.data ?? []).filter((m) => m.periodType === 'REGULAR').sort((a, b) => b.year * 12 + b.month - (a.year * 12 + a.month));
  const [duesMonthId, setDuesMonthId] = useState<string | undefined>();
  const [spendMonthId, setSpendMonthId] = useState<string | undefined>();
  const [text, setText] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (duesMonthId || !regular.length) return;
    const t = today();
    const current = regular.find((m) => m.year === Number(t.slice(0, 4)) && m.month === Number(t.slice(5, 7))) ?? regular[0]!;
    setDuesMonthId(current.id);
  }, [duesMonthId, regular]);

  const msg = useMonthlyMessage(duesMonthId, spendMonthId);
  useEffect(() => {
    if (msg.data) setText(msg.data.text);
  }, [msg.data]);

  if (months.isLoading) return <LoadingState />;
  if (months.isError) return <ErrorState message={errorMessage(months.error)} onRetry={() => void months.refetch()} />;
  if (!regular.length) return <EmptyState title="مفيش شهور لسه" hint="افتح أول شهر من تاب الشهور." icon="calendar-outline" />;

  const options = regular.slice(0, 6).map((m) => ({ value: m.id, label: monthLabel(m.year, m.month) }));
  const effectiveSpend = spendMonthId ?? msg.data?.spendMonth?.id ?? '';

  async function sendWhatsApp() {
    const url = `https://wa.me/?text=${encodeURIComponent(text)}`;
    if (Platform.OS === 'web') window.open(url, '_blank');
    else await Linking.openURL(url);
  }
  async function shareOrCopy() {
    if (Platform.OS === 'web') {
      try {
        await navigator.clipboard.writeText(text);
        setNotice('اتنسخت الرسالة');
      } catch {
        setNotice('مقدرتش أنسخ، حدد النص وانسخه يدوي');
      }
      return;
    }
    await Share.share({ message: text });
  }

  return (
    <Screen>
      <SectionTitle>مطلوب شهر</SectionTitle>
      <Choices value={duesMonthId ?? ''} options={options} onChange={(v) => { setDuesMonthId(v); setSpendMonthId(undefined); }} />
      <SectionTitle>مصاريف شهر</SectionTitle>
      <Choices value={effectiveSpend} options={options} onChange={(v) => setSpendMonthId(v)} />

      {msg.isLoading ? <LoadingState /> : null}
      {msg.isError ? <Banner message={errorMessage(msg.error)} /> : null}
      {msg.data ? (
        <Card>
          <Body muted>تقدر تعدّل النص هنا قبل ما تبعته (التعديل للرسالة دي بس).</Body>
          <TextInput
            value={text}
            onChangeText={setText}
            multiline
            textAlign={START}
            style={{
              minHeight: 260,
              borderWidth: 1,
              borderColor: colors.border,
              borderRadius: radius.md,
              padding: spacing.md,
              color: colors.text,
              fontSize: font.md,
              textAlignVertical: 'top',
              writingDirection: 'rtl',
            }}
          />
          {notice ? <Banner tone="success" message={notice} /> : null}
          <Button title="ابعت على واتساب" icon="logo-whatsapp" onPress={() => void sendWhatsApp()} />
          <Button title={Platform.OS === 'web' ? 'نسخ الرسالة' : 'مشاركة / نسخ'} icon="copy-outline" variant="secondary" onPress={() => void shareOrCopy()} />
          <Button title="رجّع النص الأصلي" icon="refresh-outline" variant="ghost" onPress={() => setText(msg.data!.text)} />
        </Card>
      ) : null}

      {canOperate ? (
        <Button title="إعدادات الرسالة" icon="settings-outline" variant="ghost" onPress={() => router.push('/message-settings')} />
      ) : null}
    </Screen>
  );
}
