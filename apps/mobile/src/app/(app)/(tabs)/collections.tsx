import { router } from 'expo-router';
import { useState } from 'react';
import { FlatList, View } from 'react-native';
import { usePersons } from '@/features/people/api';
import { usePermissions } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { useDebounced } from '@/lib/useDebounced';
import { Avatar, Body, EmptyState, ErrorState, Field, ListRow, LoadingState } from '@/ui/components';
import { colors } from '@/ui/theme';

/** Collections: pick the person who is paying. */
export default function CollectionsScreen() {
  const { canOperate } = usePermissions();
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search.trim(), 300);
  const q = usePersons(debounced || undefined);

  if (!canOperate) {
    return <EmptyState title="التحصيل للمدير والمحاسب" hint="تقدر تشوف كشوف الحساب من شاشة السكان." />;
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.background, padding: 16, gap: 12 }}>
      <Body muted>اختار الشخص اللي بيدفع.</Body>
      <Field label="بحث" value={search} onChangeText={setSearch} placeholder="الاسم أو رقم التليفون" />
      {q.isLoading ? (
        <LoadingState />
      ) : q.isError ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <FlatList
          data={q.data}
          keyExtractor={(p) => p.id}
          contentContainerStyle={{ gap: 8, paddingBottom: 24 }}
          ListEmptyComponent={<EmptyState title="مفيش نتائج" />}
          renderItem={({ item }) => (
            <ListRow
              left={<Avatar name={item.fullName} />}
              title={item.fullName}
              subtitle={item.currentApartments.length ? `شقق: ${item.currentApartments.map((a) => a.apartmentNumber).join('، ')}` : 'بدون شقق حالياً'}
              onPress={() => router.push({ pathname: '/collections/[personId]', params: { personId: item.id } })}
            />
          )}
        />
      )}
    </View>
  );
}
