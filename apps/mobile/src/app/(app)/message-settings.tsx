import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import type { MessageLineSetting, MessageSettings } from '@bfm/contracts';
import { useMessageSettings, useSaveMessageSettings } from '@/features/reports/api';
import { errorMessage } from '@/lib/errors';
import { MONEY_INPUT_RE } from '@/lib/format';
import { Banner, Body, Button, Card, Choices, EmptyState, ErrorState, Field, LoadingState, MoneyField, Screen, SectionTitle } from '@/ui/components';

const DEFAULT_LINE: MessageLineSetting = { label: null, spendingDisplay: 'SPENT', note: null, perApartment: 'FROM_DUES', fixedAmount: null };

/** Per recurring expense: how it appears in the WhatsApp message (text only — accounting is untouched). */
export default function MessageSettingsScreen() {
  const q = useMessageSettings();
  const save = useSaveMessageSettings();
  const [draft, setDraft] = useState<MessageSettings | null>(null);

  useEffect(() => {
    if (q.data && !draft) setDraft(q.data.settings);
  }, [q.data, draft]);

  if (q.isLoading || (q.data && !draft)) return <LoadingState />;
  if (q.isError || !q.data || !draft) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;

  const line = (id: string) => draft.lines[id] ?? DEFAULT_LINE;
  const setLine = (id: string, patch: Partial<MessageLineSetting>) =>
    setDraft({ ...draft, lines: { ...draft.lines, [id]: { ...line(id), ...patch } } });

  const invalidFixed = q.data.templates.filter((t) => {
    const l = line(t.templateId);
    return l.perApartment === 'FIXED' && !MONEY_INPUT_RE.test((l.fixedAmount ?? '').trim());
  });

  function submit() {
    if (!draft) return;
    const lines = Object.fromEntries(
      Object.entries(draft.lines).map(([id, l]) => [
        id,
        {
          ...l,
          label: l.label?.trim() || null,
          note: l.note?.trim() || null,
          fixedAmount: l.perApartment === 'FIXED' ? (l.fixedAmount ?? '').trim() : null,
        },
      ]),
    );
    save.mutate({ ...draft, footer: draft.footer?.trim() || null, lines }, { onSuccess: () => router.back() });
  }

  return (
    <Screen>
      <Banner tone="info" message="الإعدادات دي بتأثر على نص الرسالة بس، مش على الحسابات ولا المطلوب الفعلي من السكان." />
      <Card>
        <Field label="التحية في أول الرسالة" value={draft.greeting} onChangeText={(v) => setDraft({ ...draft, greeting: v })} multiline />
        <Field label="سطر في آخر الرسالة (اختياري)" value={draft.footer ?? ''} onChangeText={(v) => setDraft({ ...draft, footer: v })} multiline />
      </Card>

      <SectionTitle>المصروفات المتكررة</SectionTitle>
      {!q.data.templates.length ? <EmptyState title="مفيش مصروفات متكررة" hint="المصروفات المتغيرة بتظهر في الرسالة بمبلغها تلقائي." /> : null}
      {q.data.templates.map((t) => {
        const l = line(t.templateId);
        return (
          <Card key={t.templateId}>
            <SectionTitle>{t.name}</SectionTitle>
            <Field label="الاسم في الرسالة (اختياري)" placeholder={t.name} value={l.label ?? ''} onChangeText={(v) => setLine(t.templateId, { label: v })} />
            <Body muted>في قائمة المصاريف</Body>
            <Choices
              value={l.spendingDisplay}
              options={[
                { value: 'SPENT', label: 'بالمبلغ اللي اتصرف' },
                { value: 'NAME_ONLY', label: 'الاسم بس' },
                { value: 'HIDDEN', label: 'ميظهرش' },
              ]}
              onChange={(v) => setLine(t.templateId, { spendingDisplay: v })}
            />
            <Field label="ملاحظة بعد البند (اختياري)" placeholder="(مره واحده)" value={l.note ?? ''} onChangeText={(v) => setLine(t.templateId, { note: v })} />
            <Body muted>المطلوب من كل شقة في الرسالة</Body>
            <Choices
              value={l.perApartment}
              options={[
                { value: 'FROM_DUES', label: 'من المستحقات الفعلية' },
                { value: 'FIXED', label: 'مبلغ ثابت' },
              ]}
              onChange={(v) => setLine(t.templateId, { perApartment: v })}
            />
            {l.perApartment === 'FIXED' ? (
              <MoneyField
                label="المبلغ لكل شقة"
                value={l.fixedAmount ?? ''}
                onChangeText={(v) => setLine(t.templateId, { fixedAmount: v })}
                hint="بيظهر للشقق المشاركة في البند بس"
              />
            ) : null}
          </Card>
        );
      })}

      {invalidFixed.length ? <Banner tone="warning" message={`اكتب المبلغ الثابت لـ: ${invalidFixed.map((t) => t.name).join('، ')}`} /> : null}
      {save.isError ? <Banner message={errorMessage(save.error)} /> : null}
      <Button title="حفظ" icon="checkmark-outline" onPress={submit} loading={save.isPending} disabled={invalidFixed.length > 0} />
    </Screen>
  );
}
