import { useState } from 'react';
import { View } from 'react-native';
import { Badge, Body, ErrorState, Field, ListRow, LoadingState } from '@/ui/components';
import { errorMessage } from '@/lib/errors';
import { usePersons } from './api';

/** Select an ACTIVE person (search by name or phone). */
export function PersonPicker({
  value,
  onChange,
  excludeId,
}: {
  value: string | null;
  onChange: (id: string) => void;
  excludeId?: string;
}) {
  const [search, setSearch] = useState('');
  const q = usePersons(search.trim() || undefined);

  return (
    <View style={{ gap: 8 }}>
      <Field label="ابحث عن الشخص المسؤول" value={search} onChangeText={setSearch} placeholder="الاسم أو رقم التليفون" />
      {q.isLoading ? <LoadingState /> : null}
      {q.isError ? <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
      {q.data
        ?.filter((p) => p.status === 'ACTIVE' && p.id !== excludeId)
        .slice(0, 8)
        .map((p) => (
          <ListRow
            key={p.id}
            title={p.fullName}
            subtitle={p.currentApartments.length ? `شقق: ${p.currentApartments.map((a) => a.apartmentNumber).join('، ')}` : 'بدون شقق'}
            right={value === p.id ? <Badge label="مختار" tone="success" /> : null}
            onPress={() => onChange(p.id)}
          />
        ))}
      {q.data && q.data.length === 0 ? <Body muted>مفيش نتائج. أضف الشخص من شاشة السكان الأول.</Body> : null}
    </View>
  );
}
