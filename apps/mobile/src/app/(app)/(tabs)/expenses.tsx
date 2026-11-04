import { router } from 'expo-router';
import { useState } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';
import { useCreateMonth, useMonths, useNextMonth } from '@/features/expenses/api';
import { monthStatusLabels } from '@/features/expenses/labels';
import { newIdempotencyKey } from '@/lib/api';
import { usePermissions } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { formatDate, formatMoney, monthLabel } from '@/lib/format';
import { Badge, Banner, Body, Button, EmptyState, ErrorState, ListRow, LoadingState } from '@/ui/components';
import { colors } from '@/ui/theme';

export default function MonthsScreen() {
  const { canOperate } = usePermissions();
  const months = useMonths();
  const next = useNextMonth();
  const create = useCreateMonth();
  const [key, setKey] = useState(newIdempotencyKey);

  function openNext() {
    if (!next.data) return;
    create.mutate(
      { body: next.data, idempotencyKey: key },
      {
        onSuccess: (m) => {
          setKey(newIdempotencyKey()); // next month gets a new key
          router.push({ pathname: '/months/[id]', params: { id: m.id } });
        },
      },
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.background, padding: 16, gap: 12 }}>
      {create.isError ? <Banner message={errorMessage(create.error)} /> : null}
      {canOperate && next.data?.canCreate ? (
        <Button title={`فتح شهر ${monthLabel(next.data.year, next.data.month)}`} onPress={openNext} loading={create.isPending} />
      ) : null}
      {canOperate && next.data && !next.data.canCreate ? (
        <Body muted>
          الشهر الجاي ({monthLabel(next.data.year, next.data.month)}) هتقدر تفتحه من يوم {formatDate(next.data.startsOn)}.
        </Body>
      ) : null}
      <Button title="المصروفات المتكررة" variant="secondary" onPress={() => router.push('/templates')} />
      {months.isLoading ? (
        <LoadingState />
      ) : months.isError ? (
        <ErrorState message={errorMessage(months.error)} onRetry={() => void months.refetch()} />
      ) : (
        <FlatList
          data={months.data}
          keyExtractor={(m) => m.id}
          contentContainerStyle={{ gap: 8, paddingBottom: 24 }}
          refreshControl={<RefreshControl refreshing={months.isRefetching} onRefresh={() => void months.refetch()} />}
          ListEmptyComponent={<EmptyState title="لسه مفيش شهور" hint="افتح أول شهر عشان تبدأ تسجل المصروفات." />}
          renderItem={({ item }) => (
            <ListRow
              title={monthLabel(item.year, item.month)}
              subtitle={`معتمد: ${formatMoney(item.approvedTotal)}${item.counts.draft ? ` · ${item.counts.draft} مسودة` : ''}`}
              right={<Badge label={monthStatusLabels[item.status].label} tone={monthStatusLabels[item.status].tone} />}
              onPress={() => router.push({ pathname: '/months/[id]', params: { id: item.id } })}
            />
          )}
        />
      )}
    </View>
  );
}
