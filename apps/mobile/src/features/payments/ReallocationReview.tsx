import { useState } from 'react';
import type { ReallocationDto } from '@bfm/contracts';
import { errorMessage } from '@/lib/errors';
import { formatMoney } from '@/lib/format';
import { Banner, Body, Button, Card, SectionTitle } from '@/ui/components';
import { periodLabel } from './labels';

/**
 * "Review before confirm" for changes that lower a due below what was already paid (BRD v1.1 §5).
 * guard(dryRun, run): runs the server dry-run first; if money would be re-allocated, shows the review;
 * otherwise runs the real action directly.
 */
export function useReallocationGuard() {
  const [pending, setPending] = useState<{ reallocations: ReallocationDto[]; run: () => void } | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function guard(dryRun: () => Promise<{ reallocations: ReallocationDto[] }>, run: () => void) {
    setError(null);
    setChecking(true);
    try {
      const r = await dryRun();
      if (r.reallocations.some((x) => x.moves.length > 0)) setPending({ reallocations: r.reallocations, run });
      else run();
    } catch (err) {
      setError(err);
    } finally {
      setChecking(false);
    }
  }

  return { pending, checking, error, guard, clear: () => setPending(null) };
}

export function ReallocationReview({
  reallocations,
  loading,
  onConfirm,
  onCancel,
}: {
  reallocations: ReallocationDto[];
  loading: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Card>
      <SectionTitle>مراجعة إعادة توزيع مدفوعات</SectionTitle>
      <Body muted>التعديل ده هيخلي اللي اتدفع أكبر من المستحق في شهر. الزيادة هتتنقل لأقدم متأخرات عند نفس الساكن، والباقي هيبقى مساهمة إضافية للحصالة:</Body>
      {reallocations.map((r) => (
        <Card key={r.personId}>
          <SectionTitle>{r.personName}</SectionTitle>
          {r.moves.map((m, i) => (
            <Body key={i}>
              {formatMoney(m.amount)} من {periodLabel(m.from)} ← {m.to ? periodLabel(m.to) : 'مساهمة إضافية (الحصالة)'} · إيصال {m.receiptNumber}
            </Body>
          ))}
        </Card>
      ))}
      <Button title="موافق، نفّذ" loading={loading} onPress={onConfirm} />
      <Button title="إلغاء" variant="secondary" onPress={onCancel} />
    </Card>
  );
}

export function GuardError({ error }: { error: unknown }) {
  return error ? <Banner message={errorMessage(error)} /> : null;
}
