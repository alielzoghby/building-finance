import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Switch, Text, View } from 'react-native';
import type { LateJoinResultDto } from '@bfm/contracts';
import { previewLateJoin, useApplyLateJoin, useLateJoin } from '@/features/people/lateJoin';
import { ReallocationReview } from '@/features/payments/ReallocationReview';
import { errorMessage } from '@/lib/errors';
import { formatMoney, monthLabel } from '@/lib/format';
import { Badge, Banner, Body, Button, Card, EmptyState, ErrorState, LoadingState, Screen, SectionTitle } from '@/ui/components';
import { colors, START } from '@/ui/theme';

function Toggle({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, borderTopWidth: 1, borderTopColor: colors.border }}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.text, textAlign: START, fontWeight: '600' }}>{label}</Text>
        {hint ? <Text style={{ color: colors.textMuted, textAlign: START, fontSize: 12 }}>{hint}</Text> : null}
      </View>
      <Switch value={value} onValueChange={onChange} />
    </View>
  );
}

/** Review: which of the month's expenses the late responsible person joins; then re-allocate (approved 2026-11-04). */
export default function LateJoinScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = useLateJoin(id);
  const apply = useApplyLateJoin(id);
  const [expenseIds, setExpenseIds] = useState<Set<string> | null>(null);
  const [templateIds, setTemplateIds] = useState<Set<string> | null>(null);
  const [preview, setPreview] = useState<LateJoinResultDto | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (q.data && !expenseIds) {
      setExpenseIds(new Set(q.data.expenses.filter((e) => e.suggested || e.included).map((e) => e.expenseId)));
      setTemplateIds(new Set(q.data.templates.filter((t) => t.suggested || t.included).map((t) => t.templateId)));
    }
  }, [q.data, expenseIds]);

  if (q.isLoading || (q.data && !expenseIds)) return <LoadingState />;
  if (q.isError || !q.data || !expenseIds || !templateIds) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const d = q.data;
  if (!d.applicable || !d.month || !d.person) {
    return <EmptyState title="مفيش حاجة محتاجة مراجعة" hint={`الشقة دي مش داخلة في حساب شهر مفتوح (المهلة لحد يوم ${d.cutoffDay}).`} icon="checkmark-circle-outline" />;
  }
  const body = { expenseIds: [...expenseIds], templateIds: [...templateIds] };
  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, key: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(key);
    else next.delete(key);
    setter(next);
    setPreview(null);
  };

  async function review() {
    setChecking(true);
    setError(null);
    try {
      setPreview(await previewLateJoin(id, body));
    } catch (err) {
      setError(err);
    } finally {
      setChecking(false);
    }
  }
  const confirm = () => apply.mutate(body, { onSuccess: () => router.back() });

  return (
    <Screen>
      <Card>
        <SectionTitle>
          شقة {d.apartment.number} — {d.person.name}
        </SectionTitle>
        <Body>
          استلم الشقة وهي فاضية قبل يوم {d.cutoffDay}، فـ {monthLabel(d.month.year, d.month.month)} محسوب عليه. اختار البنود اللي هيدخل فيها، والمبالغ هيتعاد توزيعها على كل المشاركين.
        </Body>
      </Card>

      <Card>
        <SectionTitle>مصروفات {monthLabel(d.month.year, d.month.month)}</SectionTitle>
        {d.expenses.length === 0 ? <Body muted>مفيش مصروفات في الشهر ده لسه.</Body> : null}
        {d.expenses.map((e) => (
          <Toggle
            key={e.expenseId}
            label={e.name}
            hint={`${e.status === 'APPROVED' ? 'معتمد' : 'مسودة'}${e.included ? ' · داخل فيه بالفعل' : e.suggested ? ' · كل السكان داخلين فيه' : ''}`}
            value={expenseIds.has(e.expenseId)}
            onChange={(v) => toggle(expenseIds, setExpenseIds, e.expenseId, v)}
          />
        ))}
      </Card>

      {d.templates.length ? (
        <Card>
          <SectionTitle>المصروفات المتكررة للشهور الجاية</SectionTitle>
          {d.templates.map((t) => (
            <Toggle
              key={t.templateId}
              label={t.name}
              hint={t.included ? 'داخل فيه بالفعل' : t.suggested ? 'كل السكان داخلين فيه' : undefined}
              value={templateIds.has(t.templateId)}
              onChange={(v) => toggle(templateIds, setTemplateIds, t.templateId, v)}
            />
          ))}
        </Card>
      ) : null}

      {error ? <Banner message={errorMessage(error)} /> : null}
      {apply.isError ? <Banner message={errorMessage(apply.error)} /> : null}

      {!preview ? (
        <Button title="مراجعة المبالغ الجديدة" icon="calculator-outline" loading={checking} onPress={() => void review()} />
      ) : (
        <>
          <Card>
            <SectionTitle>المطلوب عن {monthLabel(d.month.year, d.month.month)} بعد إعادة الحساب</SectionTitle>
            {preview.changes.length === 0 ? <Body muted>مفيش تغيير في المبالغ.</Body> : null}
            {preview.changes.map((c) => (
              <View key={c.personId} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 4 }}>
                <Text style={{ color: colors.text, fontWeight: '600', textAlign: START, flex: 1 }}>{c.personName}</Text>
                <Text style={{ color: colors.textMuted }}>{formatMoney(c.before)}</Text>
                <Text style={{ color: colors.textMuted, marginHorizontal: 6 }}>←</Text>
                <Badge label={formatMoney(c.after)} tone={Number(c.after) > Number(c.before) ? 'warning' : 'success'} />
              </View>
            ))}
          </Card>
          {preview.reallocations.some((r) => r.moves.length) ? (
            <ReallocationReview reallocations={preview.reallocations} loading={apply.isPending} onConfirm={confirm} onCancel={() => setPreview(null)} />
          ) : (
            <>
              <Button title="تأكيد" icon="checkmark-outline" loading={apply.isPending} onPress={confirm} />
              <Button title="تعديل الاختيار" variant="secondary" onPress={() => setPreview(null)} />
            </>
          )}
        </>
      )}
    </Screen>
  );
}
