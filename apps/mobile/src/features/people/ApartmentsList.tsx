import { router } from 'expo-router';
import { useState } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';
import { usePermissions } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { useDebounced } from '@/lib/useDebounced';
import { Badge, Button, EmptyState, ErrorState, Field, IconCircle, ListRow, LoadingState } from '@/ui/components';
import { colors } from '@/ui/theme';
import { useApartments } from './api';

export function ApartmentsList() {
  const { canOperate } = usePermissions();
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search.trim(), 300);
  const q = useApartments(debounced || undefined);

  return (
    <View style={{ flex: 1, gap: 12 }}>
      <Field label="بحث برقم الشقة" value={search} onChangeText={setSearch} />
      {canOperate ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Button title="شقة" icon="add" onPress={() => router.push('/apartments/new')} />
          </View>
          <View style={{ flex: 1 }}>
            <Button title="أدوار وشقق" icon="business-outline" variant="secondary" onPress={() => router.push('/apartments/bulk')} />
          </View>
        </View>
      ) : null}
      {q.isLoading ? (
        <LoadingState />
      ) : q.isError ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <FlatList
          data={q.data}
          keyExtractor={(a) => a.id}
          contentContainerStyle={{ gap: 8, paddingBottom: 24 }}
          refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} />}
          ListEmptyComponent={<EmptyState icon="business-outline" title={debounced ? 'مفيش نتائج' : 'لسه مفيش شقق'} />}
          renderItem={({ item }) => (
            <ListRow
              left={
                <IconCircle
                  icon="home-outline"
                  color={item.currentAssignment ? colors.primary : colors.textSubtle}
                  bg={item.currentAssignment ? colors.primarySoft : colors.badgeBg}
                />
              }
              title={`شقة ${item.apartmentNumber} · الدور ${item.floorNumber}`}
              subtitle={item.currentAssignment ? item.currentAssignment.personName : 'من غير مسؤول'}
              right={
                item.status === 'INACTIVE' ? <Badge label="غير نشطة" tone="danger" /> : !item.currentAssignment ? <Badge label="فاضية" tone="warning" /> : null
              }
              onPress={() => router.push({ pathname: '/apartments/[id]', params: { id: item.id } })}
            />
          )}
        />
      )}
    </View>
  );
}
