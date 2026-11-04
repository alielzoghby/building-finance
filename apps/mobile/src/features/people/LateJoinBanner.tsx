import { router } from 'expo-router';
import { monthLabel } from '@/lib/format';
import { usePermissions } from '@/lib/auth';
import { Banner, Button, Card } from '@/ui/components';
import { useLateJoin } from './lateJoin';

/** On the apartment screen: the apartment was taken within the cutoff → review the month's expenses. */
export function LateJoinBanner({ apartmentId }: { apartmentId: string }) {
  const { canOperate } = usePermissions();
  const q = useLateJoin(apartmentId);
  const d = q.data;
  if (!d?.applicable || !d.pending || !d.month || !d.person) return null;
  return (
    <Card>
      <Banner
        tone="warning"
        message={`${d.person.name} استلم الشقة قبل يوم ${d.cutoffDay} من ${monthLabel(d.month.year, d.month.month)}، فالشهر ده محسوب عليه. راجع البنود علشان يتعاد توزيعها على السكان.`}
      />
      {canOperate ? (
        <Button title="مراجعة البنود" icon="list-outline" onPress={() => router.push({ pathname: '/apartments/late-join/[id]', params: { id: apartmentId } })} />
      ) : null}
    </Card>
  );
}
