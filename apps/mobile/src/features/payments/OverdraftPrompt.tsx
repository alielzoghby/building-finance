import { useState } from 'react';
import { usePermissions } from '@/lib/auth';
import { ApiError, errorMessage } from '@/lib/errors';
import { formatMoney } from '@/lib/format';
import { Banner, Body, Button, Card, Field, SectionTitle } from '@/ui/components';
import { accountLabels } from './labels';

export function isOverdraftError(err: unknown): err is ApiError {
  return err instanceof ApiError && err.code === 'OVERDRAFT_REQUIRES_APPROVAL';
}

/**
 * Shown when an operation would make an account negative (BRD v1.1 §7).
 * An ADMIN can approve with a reason; others see who must approve.
 */
export function OverdraftPrompt({
  error,
  loading,
  onApprove,
}: {
  error: unknown;
  loading: boolean;
  onApprove: (reason: string) => void;
}) {
  const { isAdmin } = usePermissions();
  const [reason, setReason] = useState('');
  if (!isOverdraftError(error)) return error ? <Banner message={errorMessage(error)} /> : null;
  const d = (error.details ?? {}) as { account?: 'OPERATING' | 'RESERVE'; balance?: string; after?: string };

  return (
    <Card>
      <SectionTitle>الرصيد مش كفاية</SectionTitle>
      <Body>
        {d.account ? accountLabels[d.account] : 'الحساب'}: الرصيد الحالي {formatMoney(d.balance)}، وبعد العملية هيبقى {formatMoney(d.after)}.
      </Body>
      {isAdmin ? (
        <>
          <Field label="سبب الموافقة على رصيد سالب *" value={reason} onChangeText={setReason} />
          <Button title="موافقة وتنفيذ" variant="danger" loading={loading} disabled={reason.trim().length < 3} onPress={() => onApprove(reason.trim())} />
        </>
      ) : (
        <Body muted>الموافقة على رصيد سالب للمدير بس. اطلب منه ينفذ العملية، أو اعمل تحويل من الحساب التاني الأول.</Body>
      )}
    </Card>
  );
}
