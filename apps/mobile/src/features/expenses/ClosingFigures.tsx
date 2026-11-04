import { Money } from '@bfm/domain';
import { Text, View } from 'react-native';
import type { ClosingFiguresDto } from '@bfm/contracts';
import { formatMoney } from '@/lib/format';
import { Card, SectionTitle } from '@/ui/components';
import { colors, START } from '@/ui/theme';

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 }}>
      <Text style={{ color: bold ? colors.text : colors.textMuted, flex: 1, textAlign: START, fontWeight: bold ? '700' : '400' }}>{label}</Text>
      <Text style={{ color: value.startsWith('-') ? colors.danger : colors.text, fontWeight: bold ? '700' : '600' }}>{formatMoney(value)}</Text>
    </View>
  );
}

const sum = (a: string, b: string) => Money.toDecimalString(Money.add(Money.parse(a), Money.parse(b)));

/** Month figures shared by the closing review and the closed-month summary. */
export function ClosingFigures({ f }: { f: ClosingFiguresDto }) {
  return (
    <>
      <Card>
        <SectionTitle>المصروفات</SectionTitle>
        <Row label="المحدد للبنود (المعتمد)" value={f.totalExpensesApproved} />
        <Row label="المصروف فعلاً" value={f.totalExpensesSpent} />
        <Row label="توفير من البنود" value={f.budgetSavings} />
        {f.overBudget !== '0.00' ? <Row label="تجاوز البنود" value={f.overBudget} /> : null}
      </Card>
      <Card>
        <SectionTitle>السكان</SectionTitle>
        <Row label="إجمالي المستحق عن الشهر" value={f.totalDues} />
        <Row label="تحصيل الشهر (تشغيلي)" value={f.currentMonthCollections} />
        <Row label="تحصيل متأخرات (الحصالة)" value={f.arrearsCollections} />
        <Row label="مساهمات إضافية (الحصالة)" value={f.extraContributions} />
        <Row label="متبقي على السكان عن الشهر" value={f.outstandingResidentDues} bold />
      </Card>
      {f.reserveLoans !== '0.00' ? (
        <Card>
          <SectionTitle>السحب من الحصالة</SectionTitle>
          <Row label="تحصيل الشهر" value={f.currentMonthCollections} />
          <Row label="سلفة من الحصالة للشهر" value={f.reserveLoans} />
          <Row label="إجمالي المتاح للشهر" value={sum(f.currentMonthCollections, f.reserveLoans)} bold />
          <Row label="بيترد للحصالة في القفل (قبل الفائض)" value={f.reserveLoanRepayment} />
          {f.reserveLoanCovered !== '0.00' ? <Row label="غطّته الحصالة (التشغيلي مكفّاش)" value={f.reserveLoanCovered} /> : null}
        </Card>
      ) : null}
      <Card>
        <SectionTitle>الأرصدة</SectionTitle>
        <Row label="التشغيلي أول الشهر" value={f.operatingOpeningBalance} />
        <Row label="التشغيلي آخر الشهر" value={f.operatingBalanceAtMonthEnd} bold />
        <Row label="الحصالة أول الشهر" value={f.reserveOpeningBalance} />
        <Row label="الحصالة آخر الشهر" value={f.reserveBalanceAtMonthEnd} bold />
      </Card>
    </>
  );
}
