import { useEffect, useState } from 'react';
import { errorMessage } from '@/lib/errors';
import { Banner, Body, Button, Card, Field } from '@/ui/components';
import { useBuilding, useSetLateJoinCutoff } from './lateJoin';

/** ADMIN: the last day of the month on which taking a vacant apartment still counts for that month. */
export function LateJoinSetting() {
  const q = useBuilding();
  const save = useSetLateJoinCutoff();
  const [day, setDay] = useState('');
  useEffect(() => {
    if (q.data) setDay(String(q.data.lateJoinCutoffDay));
  }, [q.data]);
  if (!q.data) return null;
  const n = Number(day);
  const valid = Number.isInteger(n) && n >= 1 && n <= 28;
  return (
    <Card>
      <Body muted>مهلة استلام الشقة الفاضية</Body>
      <Field
        label="آخر يوم في الشهر"
        value={day}
        onChangeText={(v) => setDay(v.replace(/[٠-٩]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))).replace(/\D/g, ''))}
        keyboardType="number-pad"
        error={day && !valid ? 'من 1 لـ 28' : null}
        hint="لو شقة فاضية اتسلمت لحد اليوم ده، الشهر بيتحسب عليها (بعد مراجعة البنود). بعده تبدأ من الشهر الجاي. 1 = اللي مسؤول يوم 1 بس."
      />
      {save.isError ? <Banner message={errorMessage(save.error)} /> : null}
      {save.isSuccess ? <Banner tone="success" message="اتحفظ." /> : null}
      <Button title="حفظ" variant="secondary" disabled={!valid || n === q.data.lateJoinCutoffDay} loading={save.isPending} onPress={() => save.mutate(n)} />
    </Card>
  );
}
