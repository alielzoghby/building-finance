import { router } from 'expo-router';
import { useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { Banner, Body, Button, Card, Field, Screen } from '@/ui/components';

/** Any user: change own password. All other devices are signed out. */
export default function ChangePasswordScreen() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);

  const tooShort = next.length > 0 && next.length < 8;
  const mismatch = confirm.length > 0 && confirm !== next;
  const same = next.length > 0 && next === current;
  const valid = current.length > 0 && next.length >= 8 && next === confirm && !same;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api.changePassword(current, next);
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Screen>
        <Banner tone="success" message="اتغيرت كلمة السر. أي جهاز تاني كان داخل بالحساب اتعمله خروج." />
        <Button title="تمام" onPress={() => router.back()} />
      </Screen>
    );
  }

  return (
    <Screen>
      <Card>
        <Field label="كلمة السر الحالية" value={current} onChangeText={setCurrent} secureTextEntry autoCapitalize="none" />
        <Field
          label="كلمة السر الجديدة"
          value={next}
          onChangeText={setNext}
          secureTextEntry
          autoCapitalize="none"
          error={tooShort ? '8 حروف على الأقل' : same ? 'لازم تبقى مختلفة عن الحالية' : null}
        />
        <Field label="أكّد كلمة السر الجديدة" value={confirm} onChangeText={setConfirm} secureTextEntry autoCapitalize="none" error={mismatch ? 'مش زي الجديدة' : null} />
        <Body muted>بعد التغيير، أي جهاز تاني داخل بحسابك هيتعمله خروج.</Body>
      </Card>
      {error ? <Banner message={errorMessage(error)} /> : null}
      <Button title="تغيير كلمة السر" icon="key-outline" disabled={!valid} loading={busy} onPress={() => void submit()} />
    </Screen>
  );
}
