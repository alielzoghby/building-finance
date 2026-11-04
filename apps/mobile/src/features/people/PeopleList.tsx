import { router } from 'expo-router';
import { useState } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';
import { usePermissions } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { useDebounced } from '@/lib/useDebounced';
import { Avatar, Badge, Button, EmptyState, ErrorState, Field, ListRow, LoadingState } from '@/ui/components';
import { usePersons } from './api';

export function PeopleList() {
  const { canOperate } = usePermissions();
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search.trim(), 300);
  const q = usePersons(debounced || undefined);

  return (
    <View style={{ flex: 1, gap: 12 }}>
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
        <View style={{ flex: 1 }}>
          <Field label="بحث" value={search} onChangeText={setSearch} placeholder="الاسم أو رقم التليفون" />
        </View>
        {canOperate ? <Button title="إضافة" icon="person-add-outline" onPress={() => router.push('/people/new')} /> : null}
      </View>
      {q.isLoading ? (
        <LoadingState />
      ) : q.isError ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <FlatList
          data={q.data}
          keyExtractor={(p) => p.id}
          contentContainerStyle={{ gap: 8, paddingBottom: 24 }}
          refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} />}
          ListEmptyComponent={
            <EmptyState icon="people-outline" title={debounced ? 'مفيش نتائج' : 'لسه مفيش سكان'} hint={debounced ? undefined : 'ابدأ بإضافة الأشخاص المسؤولين عن الشقق.'} />
          }
          renderItem={({ item }) => (
            <ListRow
              left={<Avatar name={item.fullName} />}
              title={item.fullName}
              subtitle={item.currentApartments.length ? `شقق: ${item.currentApartments.map((a) => a.apartmentNumber).join('، ')}` : 'بدون شقق حالياً'}
              right={item.status === 'INACTIVE' ? <Badge label="غير نشط" tone="danger" /> : null}
              onPress={() => router.push({ pathname: '/people/[id]', params: { id: item.id } })}
            />
          )}
        />
      )}
    </View>
  );
}
