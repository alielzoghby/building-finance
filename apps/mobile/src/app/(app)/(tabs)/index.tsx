import { Money } from '@bfm/domain';
import { router } from 'expo-router';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { monthStatusLabels } from '@/features/expenses/labels';
import { paymentKindLabels } from '@/features/payments/labels';
import { useDashboard } from '@/features/reports/api';
import { useInSetup } from '@/features/setup/api';
import { useAuth, usePermissions } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { formatDate, formatMoney, monthLabel } from '@/lib/format';
import {
  Avatar,
  Badge,
  Banner,
  Body,
  Card,
  ErrorState,
  KeyValue,
  ListRow,
  LoadingState,
  ProgressBar,
  QuickAction,
  SectionTitle,
  StatCard,
} from '@/ui/components';
import { colors, font, spacing, START } from '@/ui/theme';

/** Display-only ratio of two money strings. */
function ratio(part: string, whole: string): number {
  const w = Money.parse(whole);
  return w > 0 ? Money.parse(part) / w : 0;
}

export default function DashboardScreen() {
  const { user } = useAuth();
  const { canOperate, isAdmin } = usePermissions();
  const inSetup = useInSetup();
  const q = useDashboard();

  if (q.isLoading) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const cm = d.currentMonth;
  const overBudget = cm ? Money.parse(cm.spent) > Money.parse(cm.budget) : false;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: 48, width: '100%', maxWidth: 760, alignSelf: 'center' }}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} />}
    >
      <View style={{ gap: 2 }}>
        <Text style={{ fontSize: font.xl, fontWeight: '800', color: colors.text, textAlign: START }}>أهلاً {user?.fullName} 👋</Text>
        <Text style={{ fontSize: font.md, color: colors.textMuted, textAlign: START }}>ملخص حسابات العمارة</Text>
      </View>

      {inSetup ? <Banner tone="info" message="إنت في وضع التجهيز: ضيف وامسح وعدّل براحتك، واعتمد التجهيز من المزيد ← الإعدادات لما تخلص." /> : null}
      {d.alerts.negativeAccounts.length ? <Banner message="فيه حساب رصيده بالسالب (احتياج تمويل). راجع الخزينة." /> : null}
      {d.alerts.drafts ? <Banner tone="warning" message={`فيه ${d.alerts.drafts} مصروف مسودة مستني اعتماد، ومش داخل في مستحقات السكان.`} /> : null}
      {isAdmin && d.alerts.backupOverdue ? <Banner tone="warning" message="مفيش نسخة احتياطية من أكتر من أسبوع. نزّل نسخة من المزيد ← النسخ الاحتياطي." /> : null}
      {d.alerts.monthsReady ? <Banner tone="info" message={`فيه ${d.alerts.monthsReady} شهر جاهز للقفل.`} /> : null}

      <View style={{ flexDirection: 'row', gap: spacing.md, flexWrap: 'wrap' }}>
        <StatCard label="الرصيد التشغيلي" value={formatMoney(d.balances.operating)} icon="wallet-outline" tone="primary" onPress={() => router.push('/treasury')} />
        <StatCard
          label="الحصالة"
          value={formatMoney(d.balances.reserve)}
          icon="shield-checkmark-outline"
          tone={d.balances.reserve.startsWith('-') ? 'danger' : 'neutral'}
          onPress={() => router.push('/treasury')}
        />
      </View>

      {canOperate ? (
        <>
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <QuickAction icon="cash-outline" label="تحصيل" onPress={() => router.push('/collections')} />
            <QuickAction icon="card-outline" label="تسجيل صرف" onPress={() => router.push('/spend')} />
            <QuickAction
              icon="receipt-outline"
              label="مصروف جديد"
              onPress={() => (cm ? router.push({ pathname: '/expenses/new', params: { monthId: cm.monthId } }) : router.push('/expenses'))}
            />
          </View>
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <QuickAction icon="logo-whatsapp" label="رسالة واتساب" onPress={() => router.push('/whatsapp')} />
            <QuickAction icon="swap-horizontal-outline" label="الخزينة" onPress={() => router.push('/treasury')} />
            <QuickAction icon="bar-chart-outline" label="التقارير" onPress={() => router.push('/reports')} />
          </View>
        </>
      ) : (
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <QuickAction icon="logo-whatsapp" label="رسالة واتساب" onPress={() => router.push('/whatsapp')} />
          <QuickAction icon="bar-chart-outline" label="التقارير" onPress={() => router.push('/reports')} />
        </View>
      )}

      {cm ? (
        <Card>
          <SectionTitle action={<Badge label={monthStatusLabels[cm.status as keyof typeof monthStatusLabels]?.label ?? cm.status} tone="info" />}>
            {monthLabel(cm.year, cm.month)}
          </SectionTitle>
          <KeyValue label="المحصّل من المطلوب" value={`${formatMoney(cm.collected)} / ${formatMoney(cm.totalDue)}`} />
          <ProgressBar value={ratio(cm.collected, cm.totalDue)} />
          <KeyValue label="المصروف من الميزانية" value={`${formatMoney(cm.spent)} / ${formatMoney(cm.budget)}`} />
          <ProgressBar value={ratio(cm.spent, cm.budget)} tone={overBudget ? 'danger' : 'accent'} />
          {cm.drafts ? <Body muted>{cm.drafts} مسودة في الشهر ده</Body> : null}
          <Text onPress={() => router.push({ pathname: '/months/[id]', params: { id: cm.monthId } })} style={{ color: colors.primary, fontWeight: '700', textAlign: START }}>
            تفاصيل الشهر
          </Text>
        </Card>
      ) : (
        <Card>
          <Body muted>مفيش شهر مفتوح. افتح الشهر الحالي من تاب الشهور.</Body>
        </Card>
      )}

      <StatCard
        label="إجمالي المتأخرات على السكان"
        value={formatMoney(d.totalOutstanding)}
        icon="alert-circle-outline"
        tone={Money.parse(d.totalOutstanding) > 0 ? 'danger' : 'neutral'}
        onPress={() => router.push('/reports/arrears')}
        footer={d.residentCreditsTotal !== '0.00' ? <Body muted>للسكان عند العمارة: {formatMoney(d.residentCreditsTotal)}</Body> : undefined}
      />

      {d.residents.length ? (
        <>
          <SectionTitle>السكان ({d.residents.length})</SectionTitle>
          {d.residents.map((x) => {
            const owes = Money.parse(x.outstanding) > 0;
            return (
              <ListRow
                key={x.personId}
                left={<Avatar name={x.personName} />}
                title={x.personName}
                subtitle={x.apartments.length ? `${x.apartments.length === 1 ? 'شقة' : 'شقق'} ${x.apartments.join('، ')}` : 'مالوش شقة حالياً'}
                right={
                  owes ? (
                    <Text style={{ color: colors.danger, fontWeight: '700' }}>{formatMoney(x.outstanding)}</Text>
                  ) : (
                    <Badge label="مفيش عليه" tone="success" />
                  )
                }
                onPress={() => router.push({ pathname: '/people/statement/[id]', params: { id: x.personId } })}
              />
            );
          })}
        </>
      ) : null}

      {d.recentPayments.length ? (
        <>
          <SectionTitle>آخر التحصيلات</SectionTitle>
          {d.recentPayments.map((p) => (
            <ListRow
              key={p.id}
              left={<Avatar name={p.personName} />}
              title={`${p.personName} — ${formatMoney(p.amount)}`}
              subtitle={`${p.receiptNumber} · ${formatDate(p.receivedAt.slice(0, 10))}${p.kind !== 'COLLECTION' ? ` · ${paymentKindLabels[p.kind as keyof typeof paymentKindLabels]}` : ''}`}
              right={p.status === 'REVERSED' ? <Badge label="معكوس" tone="danger" /> : null}
              onPress={() => router.push({ pathname: '/payments/[id]', params: { id: p.id } })}
            />
          ))}
        </>
      ) : null}

      {d.lastClosure ? (
        <Card>
          <SectionTitle>آخر شهر اتقفل: {monthLabel(d.lastClosure.year, d.lastClosure.month)}</SectionTitle>
          {d.lastClosure.surplus !== '0.00' ? <KeyValue label="الفائض / المرحّل للحصالة" value={`${formatMoney(d.lastClosure.surplus)} / ${formatMoney(d.lastClosure.transferred)}`} /> : null}
          {d.lastClosure.deficit !== '0.00' ? <KeyValue label="العجز / المغطّى" value={`${formatMoney(d.lastClosure.deficit)} / ${formatMoney(d.lastClosure.covered)}`} valueColor={colors.danger} /> : null}
          {d.lastClosure.surplus === '0.00' && d.lastClosure.deficit === '0.00' ? <Body muted>مفيش فائض ولا عجز.</Body> : null}
        </Card>
      ) : null}
    </ScrollView>
  );
}
