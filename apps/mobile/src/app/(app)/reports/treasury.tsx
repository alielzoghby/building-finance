import { useState } from 'react';
import { accountLabels, ledgerTypeLabels } from '@/features/payments/labels';
import { useTreasuryReport } from '@/features/reports/api';
import { buildHtml, exportPdf } from '@/features/reports/pdf';
import { errorMessage } from '@/lib/errors';
import { formatMoney, today } from '@/lib/format';
import { Banner, Button, Card, Divider, ErrorState, KeyValue, LoadingState, Screen, SectionTitle } from '@/ui/components';
import { DateField } from '@/ui/DateField';
import { colors } from '@/ui/theme';

export default function TreasuryReportScreen() {
  const t = today();
  const [from, setFrom] = useState(`${t.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(t);
  const q = useTreasuryReport(from, to);
  const label = (type: string) => ledgerTypeLabels[type] ?? type;

  const pdf = () =>
    q.data &&
    exportPdf(
      buildHtml('تقرير الخزينة', `من ${from} إلى ${to}`, [
        ...q.data.accounts.map((a) => ({
          title: accountLabels[a.account],
          lines: [
            ['رصيد أول الفترة', formatMoney(a.opening)] as [string, string],
            ...a.inflows.map((x) => [`+ ${label(x.type)}`, formatMoney(x.amount)] as [string, string]),
            ...a.outflows.map((x) => [`− ${label(x.type)}`, formatMoney(x.amount)] as [string, string]),
            ['رصيد آخر الفترة', formatMoney(a.closing)] as [string, string],
          ],
        })),
      ]),
      'تقرير الخزينة',
    );

  return (
    <Screen>
      <Card>
        <DateField label="من" value={from} onChange={setFrom} max={to} />
        <DateField label="إلى" value={to} onChange={setTo} min={from} max={t} />
      </Card>
      {from > to ? <Banner message="تاريخ البداية بعد تاريخ النهاية." /> : null}
      {q.isLoading ? <LoadingState /> : null}
      {q.isError ? <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} /> : null}
      {q.data ? (
        <>
          {q.data.accounts.map((a) => (
            <Card key={a.account}>
              <SectionTitle>{accountLabels[a.account]}</SectionTitle>
              <KeyValue label="رصيد أول الفترة" value={formatMoney(a.opening)} bold />
              {a.inflows.map((x) => (
                <KeyValue key={`in-${x.type}`} label={`+ ${label(x.type)}`} value={formatMoney(x.amount)} valueColor={colors.success} />
              ))}
              {a.outflows.map((x) => (
                <KeyValue key={`out-${x.type}`} label={`− ${label(x.type)}`} value={formatMoney(x.amount)} valueColor={colors.danger} />
              ))}
              <Divider />
              <KeyValue label="رصيد آخر الفترة" value={formatMoney(a.closing)} bold />
            </Card>
          ))}
          <Button title="تصدير PDF" icon="document-text-outline" variant="secondary" onPress={() => void pdf()} />
        </>
      ) : null}
    </Screen>
  );
}
