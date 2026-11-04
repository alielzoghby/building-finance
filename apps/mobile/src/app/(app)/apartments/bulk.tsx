import { useMutation, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import {
  ApartmentLayoutError,
  generateApartmentLayout,
  type GeneratedApartment,
  type NumberingStyle,
} from '@bfm/domain';
import type { BulkCreateApartmentsRequest, BulkCreateApartmentsResultDto } from '@bfm/contracts';
import { api, newIdempotencyKey } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { Banner, Body, Button, Card, Field, Screen, SectionTitle } from '@/ui/components';
import { colors, radius, spacing, START } from '@/ui/theme';

const styles: { value: NumberingStyle; label: string; example: string }[] = [
  { value: 'SEQUENTIAL', label: 'ترقيم مسلسل', example: 'الدور الأول 1، 2 · التاني 3، 4 …' },
  { value: 'FLOOR_BASED', label: 'برقم الدور', example: 'الدور الأول 101، 102 · التاني 201، 202 …' },
];

function toInt(s: string): number {
  return /^\d+$/.test(s.trim()) ? Number(s.trim()) : NaN;
}

export default function BulkApartmentsScreen() {
  const qc = useQueryClient();
  const [floors, setFloors] = useState('12');
  const [perFloor, setPerFloor] = useState('2');
  const [startFloor, setStartFloor] = useState('1');
  const [numbering, setNumbering] = useState<NumberingStyle>('SEQUENTIAL');
  const [startNumber, setStartNumber] = useState('1');
  const [idempotencyKey] = useState(newIdempotencyKey);

  const input: BulkCreateApartmentsRequest = {
    floors: toInt(floors),
    perFloor: toInt(perFloor),
    startFloor: toInt(startFloor),
    numbering,
    ...(numbering === 'SEQUENTIAL' ? { startNumber: toInt(startNumber) } : {}),
  };

  // Same function the server uses, so the preview matches exactly what will be saved.
  const preview = useMemo<{ list: GeneratedApartment[] } | { error: string }>(() => {
    try {
      return { list: generateApartmentLayout(input) };
    } catch (e) {
      return { error: e instanceof ApartmentLayoutError ? 'راجع الأرقام: عدد الأدوار من 1 لـ 200، والشقق في الدور من 1 لـ 50، والإجمالي 500 شقة بالكتير.' : 'قيم غير صحيحة' };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [floors, perFloor, startFloor, numbering, startNumber]);

  const create = useMutation({
    mutationFn: () => api.request<BulkCreateApartmentsResultDto>('POST', '/apartments/bulk', input, { idempotencyKey }),
    onSuccess: () => Promise.all(['apartments', 'setup'].map((k) => qc.invalidateQueries({ queryKey: [k] }))),
  });

  const taken =
    create.error instanceof ApiError && create.error.code === 'APARTMENT_NUMBERS_TAKEN'
      ? ((create.error.details as { apartmentNumbers?: string[] })?.apartmentNumbers ?? [])
      : [];

  // Group the preview by floor
  const byFloor = new Map<number, GeneratedApartment[]>();
  if ('list' in preview) {
    for (const a of preview.list) byFloor.set(a.floorNumber, [...(byFloor.get(a.floorNumber) ?? []), a]);
  }

  return (
    <Screen>
      <Card>
        <SectionTitle>شكل العمارة</SectionTitle>
        <Field label="عدد الأدوار" value={floors} onChangeText={setFloors} keyboardType="number-pad" />
        <Field label="عدد الشقق في كل دور" value={perFloor} onChangeText={setPerFloor} keyboardType="number-pad" />
        <Field label="أول دور (0 = أرضي)" value={startFloor} onChangeText={setStartFloor} keyboardType="number-pad" />
      </Card>

      <Card>
        <SectionTitle>طريقة ترقيم الشقق</SectionTitle>
        {styles.map((s) => (
          <Pressable
            key={s.value}
            onPress={() => setNumbering(s.value)}
            accessibilityRole="radio"
            accessibilityState={{ selected: numbering === s.value }}
            style={{
              padding: spacing.md,
              borderRadius: radius.md,
              borderWidth: 1,
              borderColor: numbering === s.value ? colors.primary : colors.border,
              backgroundColor: numbering === s.value ? colors.successBg : colors.surface,
            }}
          >
            <Text style={{ color: colors.text, fontWeight: '700', textAlign: START }}>{s.label}</Text>
            <Text style={{ color: colors.textMuted, textAlign: START }}>{s.example}</Text>
          </Pressable>
        ))}
        {numbering === 'SEQUENTIAL' ? (
          <Field label="أول رقم" value={startNumber} onChangeText={setStartNumber} keyboardType="number-pad" />
        ) : null}
      </Card>

      <Card>
        <SectionTitle>معاينة</SectionTitle>
        {'error' in preview ? (
          <Banner message={preview.error} />
        ) : (
          <>
            <Body>هيتضاف {preview.list.length} شقة، من غير مسؤولين. هتعيّن المسؤول لكل شقة بعدين.</Body>
            {[...byFloor.entries()].map(([floor, list]) => (
              <View key={floor} style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'center' }}>
                <Text style={{ color: colors.textMuted, width: 70, textAlign: START }}>{floor === 0 ? 'أرضي' : `دور ${floor}`}</Text>
                <Text style={{ color: colors.text, flex: 1, textAlign: START }}>{list.map((a) => a.apartmentNumber).join('، ')}</Text>
              </View>
            ))}
          </>
        )}
      </Card>

      {create.isError ? (
        <Banner
          message={taken.length ? `الأرقام دي موجودة قبل كده، ومفيش ولا شقة اتضافت: ${taken.join('، ')}` : errorMessage(create.error)}
        />
      ) : null}
      {create.isSuccess ? <Banner tone="success" message={`اتضاف ${create.data.created} شقة.`} /> : null}

      {create.isSuccess ? (
        <Button title="رجوع لقائمة الشقق" onPress={() => router.back()} />
      ) : (
        <Button
          title={'list' in preview ? `إضافة ${preview.list.length} شقة` : 'إضافة'}
          disabled={'error' in preview}
          loading={create.isPending}
          onPress={() => create.mutate()}
        />
      )}
    </Screen>
  );
}
