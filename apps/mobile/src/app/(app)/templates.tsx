import { router } from 'expo-router';
import { FlatList, View } from 'react-native';
import { useTemplates } from '@/features/expenses/api';
import { methodLabels } from '@/features/expenses/labels';
import { usePermissions } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { formatMoney } from '@/lib/format';
import { Badge, Button, EmptyState, ErrorState, ListRow, LoadingState } from '@/ui/components';
import { colors } from '@/ui/theme';

export default function TemplatesScreen() {
  const { canOperate } = usePermissions();
  const q = useTemplates();

  return (
    <View style={{ flex: 1, backgroundColor: colors.background, padding: 16, gap: 12 }}>
      {canOperate ? <Button title="إضافة مصروف متكرر" onPress={() => router.push('/templates/new')} /> : null}
      {q.isLoading ? (
        <LoadingState />
      ) : q.isError ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <FlatList
          data={q.data}
          keyExtractor={(t) => t.id}
          contentContainerStyle={{ gap: 8, paddingBottom: 24 }}
          ListEmptyComponent={<EmptyState title="مفيش مصروفات متكررة" hint="زي النظافة، والبواب، والكهرباء." />}
          renderItem={({ item }) => (
            <ListRow
              title={item.name}
              subtitle={`${methodLabels[item.allocationMethod]}${item.defaultAmount ? ` · ${formatMoney(item.defaultAmount)}` : ''}${item.uniformRate ? ` · ${formatMoney(item.uniformRate)} للشقة` : ''} · ${item.participants.length} مشارك`}
              right={item.isActive ? null : <Badge label="متوقف" tone="danger" />}
              onPress={canOperate ? () => router.push({ pathname: '/templates/[id]', params: { id: item.id } }) : undefined}
            />
          )}
        />
      )}
    </View>
  );
}
