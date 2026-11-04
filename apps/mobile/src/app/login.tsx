import { Redirect } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { Banner, Button, Card, Field, IconCircle, LoadingState, Screen } from '@/ui/components';
import { colors, font } from '@/ui/theme';

export default function LoginScreen() {
  const { status, login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (status === 'loading') return <LoadingState />;
  if (status === 'signedIn') return <Redirect href="/" />;

  async function submit() {
    if (!email.trim() || !password) {
      setError('اكتب الإيميل وكلمة السر.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await login(email.trim(), password);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <View style={{ marginTop: 64, marginBottom: 16, alignItems: 'center', gap: 12 }}>
        <IconCircle icon="business" size={72} color={colors.primaryText} bg={colors.primary} />
        <Text style={{ fontSize: font.xxl, fontWeight: '800', color: colors.text }}>حسابات العمارة</Text>
        <Text style={{ fontSize: font.md, color: colors.textMuted }}>المصروفات والتحصيل والخزينة في مكان واحد</Text>
      </View>
      <Card>
        {error ? <Banner message={error} /> : null}
        <Field
          label="الإيميل"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          textContentType="username"
        />
        <Field
          label="كلمة السر"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="password"
          textContentType="password"
          onSubmitEditing={submit}
        />
        <Button title="تسجيل الدخول" icon="log-in-outline" onPress={submit} loading={busy} />
      </Card>
    </Screen>
  );
}
