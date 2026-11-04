import { Pressable, Text, View } from 'react-native';
import type { AllocationMethodValue } from '@bfm/contracts';
import { MONEY_INPUT_RE } from '@/lib/format';
import { Badge, Body, Card, Field, SectionTitle, MoneyField } from '@/ui/components';
import { colors, radius, spacing, START } from '@/ui/theme';
import { methodLabels } from './labels';

export interface ParticipantOption {
  personId: string;
  personName: string;
  apartments: { apartmentId: string; apartmentNumber: string }[];
}

export interface DefinitionState {
  name: string;
  description: string;
  supplierName: string;
  allocationMethod: AllocationMethodValue;
  /** Total (expense) or default amount (template) — EQUAL only. */
  amount: string;
  uniformRate: string;
  participantPersonIds: string[];
  /** apartmentId → rate — CUSTOM only. */
  rates: Record<string, string>;
}

export const emptyDefinition: DefinitionState = {
  name: '',
  description: '',
  supplierName: '',
  allocationMethod: 'EQUAL_PER_APARTMENT',
  amount: '',
  uniformRate: '',
  participantPersonIds: [],
  rates: {},
};

/** Returns an Arabic error per field, or an empty object when valid. */
export function validateDefinition(s: DefinitionState, options: ParticipantOption[]): Record<string, string> {
  const e: Record<string, string> = {};
  if (!s.name.trim()) e.name = 'اكتب اسم المصروف';
  if (s.participantPersonIds.length === 0) e.participants = 'اختار مشارك واحد على الأقل';
  if (s.allocationMethod === 'EQUAL_PER_APARTMENT' && !(MONEY_INPUT_RE.test(s.amount) && /[1-9]/.test(s.amount))) {
    e.amount = 'مبلغ غير صحيح';
  }
  if (s.allocationMethod === 'PER_APARTMENT_RATE' && !(MONEY_INPUT_RE.test(s.uniformRate) && /[1-9]/.test(s.uniformRate))) {
    e.uniformRate = 'مبلغ غير صحيح';
  }
  if (s.allocationMethod === 'CUSTOM_PER_APARTMENT') {
    const apartments = options.filter((o) => s.participantPersonIds.includes(o.personId)).flatMap((o) => o.apartments);
    if (apartments.some((a) => !MONEY_INPUT_RE.test(s.rates[a.apartmentId] ?? ''))) e.rates = 'اكتب مبلغ صحيح لكل شقة';
  }
  return e;
}

export function definitionPayload(s: DefinitionState, options: ParticipantOption[]) {
  const selectedApartments = options.filter((o) => s.participantPersonIds.includes(o.personId)).flatMap((o) => o.apartments);
  return {
    name: s.name.trim(),
    description: s.description.trim() || null,
    supplierName: s.supplierName.trim() || null,
    allocationMethod: s.allocationMethod,
    uniformRate: s.allocationMethod === 'PER_APARTMENT_RATE' ? s.uniformRate : null,
    participantPersonIds: s.participantPersonIds,
    apartmentRates:
      s.allocationMethod === 'CUSTOM_PER_APARTMENT'
        ? selectedApartments.map((a) => ({ apartmentId: a.apartmentId, rate: s.rates[a.apartmentId] ?? '' }))
        : null,
  };
}

function MethodPicker({ value, onChange }: { value: AllocationMethodValue; onChange: (v: AllocationMethodValue) => void }) {
  return (
    <View style={{ gap: spacing.sm }}>
      {(Object.keys(methodLabels) as AllocationMethodValue[]).map((m) => (
        <Pressable
          key={m}
          onPress={() => onChange(m)}
          accessibilityRole="radio"
          accessibilityState={{ selected: value === m }}
          style={{
            padding: spacing.md,
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: value === m ? colors.primary : colors.border,
            backgroundColor: value === m ? colors.successBg : colors.surface,
          }}
        >
          <Text style={{ color: colors.text, fontWeight: value === m ? '700' : '400', textAlign: START }}>{methodLabels[m]}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function ExpenseDefinitionForm({
  state,
  onChange,
  options,
  errors,
  amountLabel,
  optionsHint,
}: {
  state: DefinitionState;
  onChange: (s: DefinitionState) => void;
  options: ParticipantOption[];
  errors: Record<string, string>;
  amountLabel: string;
  optionsHint: string;
}) {
  const set = <K extends keyof DefinitionState>(k: K, v: DefinitionState[K]) => onChange({ ...state, [k]: v });
  const selected = new Set(state.participantPersonIds);
  const allSelected = options.length > 0 && options.every((o) => selected.has(o.personId));

  function toggle(personId: string) {
    const next = selected.has(personId)
      ? state.participantPersonIds.filter((id) => id !== personId)
      : [...state.participantPersonIds, personId];
    set('participantPersonIds', next);
  }

  return (
    <>
      <Card>
        <Field label="اسم المصروف *" value={state.name} onChangeText={(v) => set('name', v)} error={errors.name} />
        <Field label="المورد" value={state.supplierName} onChangeText={(v) => set('supplierName', v)} />
        <Field label="وصف" value={state.description} onChangeText={(v) => set('description', v)} multiline />
      </Card>

      <Card>
        <SectionTitle>طريقة التوزيع</SectionTitle>
        <MethodPicker value={state.allocationMethod} onChange={(v) => set('allocationMethod', v)} />
        {state.allocationMethod === 'EQUAL_PER_APARTMENT' ? (
          <MoneyField label={amountLabel} value={state.amount} onChangeText={(v) => set('amount', v)} error={errors.amount} />
        ) : null}
        {state.allocationMethod === 'PER_APARTMENT_RATE' ? (
          <>
            <MoneyField label="المبلغ لكل شقة *" value={state.uniformRate} onChangeText={(v) => set('uniformRate', v)} error={errors.uniformRate} />
            <Body muted>الإجمالي = المبلغ × عدد الشقق المشاركة، وبيتحسب تلقائي.</Body>
          </>
        ) : null}
        {state.allocationMethod === 'CUSTOM_PER_APARTMENT' ? <Body muted>هتكتب مبلغ كل شقة تحت بعد ما تختار المشاركين.</Body> : null}
      </Card>

      <Card>
        <SectionTitle>المشاركين</SectionTitle>
        <Body muted>{optionsHint}</Body>
        {errors.participants ? <Text style={{ color: colors.danger, textAlign: START }}>{errors.participants}</Text> : null}
        {options.length > 1 ? (
          <Pressable onPress={() => set('participantPersonIds', allSelected ? [] : options.map((o) => o.personId))}>
            <Text style={{ color: colors.primary, fontWeight: '600', textAlign: START }}>{allSelected ? 'إلغاء تحديد الكل' : 'تحديد الكل'}</Text>
          </Pressable>
        ) : null}
        {options.map((o) => (
          <Pressable
            key={o.personId}
            onPress={() => toggle(o.personId)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: selected.has(o.personId) }}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.md,
              padding: spacing.md,
              borderRadius: radius.md,
              borderWidth: 1,
              borderColor: selected.has(o.personId) ? colors.primary : colors.border,
            }}
          >
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.text, fontWeight: '600', textAlign: START }}>{o.personName}</Text>
              <Text style={{ color: colors.textMuted, textAlign: START }}>
                {o.apartments.length} شقة: {o.apartments.map((a) => a.apartmentNumber).join('، ')}
              </Text>
            </View>
            {selected.has(o.personId) ? <Badge label="مشارك" tone="success" /> : null}
          </Pressable>
        ))}
        {/* Selected persons that are not in the options (e.g. no apartments this month) */}
        {state.participantPersonIds
          .filter((id) => !options.some((o) => o.personId === id))
          .map((id) => (
            <Pressable key={id} onPress={() => toggle(id)}>
              <Text style={{ color: colors.textMuted, textAlign: START }}>مشارك من غير شقق في الشهر ده (اضغط للإزالة)</Text>
            </Pressable>
          ))}
      </Card>

      {state.allocationMethod === 'CUSTOM_PER_APARTMENT' && state.participantPersonIds.length > 0 ? (
        <Card>
          <SectionTitle>مبلغ كل شقة</SectionTitle>
          {errors.rates ? <Text style={{ color: colors.danger, textAlign: START }}>{errors.rates}</Text> : null}
          {options
            .filter((o) => selected.has(o.personId))
            .flatMap((o) =>
              o.apartments.map((a) => (
                <MoneyField
                  key={a.apartmentId}
                  label={`شقة ${a.apartmentNumber} — ${o.personName}`}
                  value={state.rates[a.apartmentId] ?? ''}
                  onChangeText={(v) => set('rates', { ...state.rates, [a.apartmentId]: v })}
                />
              )),
            )}
        </Card>
      ) : null}
    </>
  );
}
