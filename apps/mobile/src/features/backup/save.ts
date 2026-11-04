import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

/** Saves the backup text: share sheet on the phone (Drive, WhatsApp, Files…). */
export async function saveBackup(text: string, fileName: string): Promise<void> {
  const file = new File(Paths.cache, fileName);
  if (file.exists) file.delete();
  file.create();
  file.writeSync(text);
  await Sharing.shareAsync(file.uri, { mimeType: 'application/json', dialogTitle: 'احفظ النسخة الاحتياطية' });
}
