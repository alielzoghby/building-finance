import { useState } from 'react';
import { saveBackup } from '@/features/backup/save';
import { useBackupStatus, useRefreshBackup } from '@/features/backup/api';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { today } from '@/lib/format';
import { Badge, Banner, Body, Button, Card, ErrorState, IconCircle, ListRow, LoadingState, Screen, SectionTitle } from '@/ui/components';

const dateTime = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Cairo' });

/** ADMIN: backup status and manual download (approved 2026-11-04). */
export default function BackupScreen() {
  const q = useBackupStatus();
  const refresh = useRefreshBackup();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);

  async function download() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const text = await api.download('/backup/download');
      await saveBackup(text, `building-finance-backup-${today()}.json`);
      setSaved(true);
      await refresh();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (q.isLoading) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const s = q.data;

  return (
    <Screen>
      {s.overdue ? <Banner tone="warning" message="مفيش نسخة احتياطية من أكتر من أسبوع. نزّل نسخة دلوقتي واحفظها في مكان آمن." /> : null}
      <Card>
        <SectionTitle>النسخ الاحتياطي</SectionTitle>
        <Body>{s.lastBackupAt ? `آخر نسخة: ${dateTime.format(new Date(s.lastBackupAt))}` : 'لسه مفيش ولا نسخة.'}</Body>
        <Body muted>
          {s.autoEnabled
            ? 'فيه نسخة تلقائية كل يوم بالليل على السيرفر، ومحفوظ آخر 30 يوم.'
            : 'النسخة التلقائية اليومية مش متفعّلة على السيرفر ده، فنزّل نسخة بنفسك كل أسبوع على الأقل.'}
        </Body>
        <Body muted>الملف فيه كل بيانات العمارة (ومنها كلمات السر متشفرة)، فاحفظه في مكان خاص بيك (Drive أو عندك على الجهاز) ومتبعتوش لحد.</Body>
        {saved ? <Banner tone="success" message="النسخة اتنزلت." /> : null}
        {error ? <Banner message={errorMessage(error)} /> : null}
        <Button title="تنزيل نسخة دلوقتي" icon="cloud-download-outline" loading={busy} onPress={() => void download()} />
      </Card>

      {s.runs.length ? <SectionTitle>آخر النسخ</SectionTitle> : null}
      {s.runs.map((r) => (
        <ListRow
          key={r.id}
          left={<IconCircle icon={r.kind === 'AUTO' ? 'time-outline' : 'person-outline'} />}
          title={dateTime.format(new Date(r.createdAt))}
          subtitle={`${(r.sizeBytes / 1024).toFixed(0)} KB${r.createdByName ? ` · ${r.createdByName}` : ''}`}
          right={<Badge label={r.kind === 'AUTO' ? 'تلقائي' : 'يدوي'} tone={r.kind === 'AUTO' ? 'info' : 'neutral'} />}
        />
      ))}
    </Screen>
  );
}
