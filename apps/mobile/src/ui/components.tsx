import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps, ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import { colors, font, onSchemeChange, radius, shadow, spacing, START } from './theme';

export type IconName = ComponentProps<typeof Ionicons>['name'];
export { Ionicons };

export function Screen({ children, scroll = true }: { children: ReactNode; scroll?: boolean }) {
  if (!scroll) return <View style={styles.screen}>{children}</View>;
  return (
    <ScrollView style={styles.screenScroll} contentContainerStyle={styles.screenContent} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
}

export function Card({ children, tone }: { children: ReactNode; tone?: 'primary' | 'danger' }) {
  return (
    <View
      style={[
        styles.card,
        tone === 'primary' && { backgroundColor: colors.primary, borderColor: colors.primary },
        tone === 'danger' && { backgroundColor: colors.dangerBg, borderColor: colors.dangerBorder },
      ]}
    >
      {children}
    </View>
  );
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
      <Text style={styles.sectionTitle}>{children}</Text>
      {action}
    </View>
  );
}

export function Body({ children, muted }: { children: ReactNode; muted?: boolean }) {
  return <Text style={[styles.body, muted && styles.muted]}>{children}</Text>;
}

export function Button({
  title,
  onPress,
  variant = 'primary',
  loading,
  disabled,
  icon,
}: {
  title: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  loading?: boolean;
  disabled?: boolean;
  icon?: IconName;
}) {
  const isDisabled = disabled || loading;
  const fg =
    variant === 'secondary' || variant === 'ghost' ? colors.primary : colors.primaryText;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!isDisabled, busy: !!loading }}
      onPress={onPress}
      disabled={isDisabled}
      style={({ pressed }) => [
        styles.button,
        variant === 'secondary' && styles.buttonSecondary,
        variant === 'ghost' && styles.buttonGhost,
        variant === 'danger' && styles.buttonDanger,
        pressed && { opacity: 0.85, transform: [{ scale: 0.99 }] },
        isDisabled && { opacity: 0.5 },
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          {icon ? <Ionicons name={icon} size={18} color={fg} /> : null}
          <Text style={[styles.buttonText, { color: fg }]}>{title}</Text>
        </View>
      )}
    </Pressable>
  );
}

/** Converts Arabic-Indic digits and separators typed on Arabic keyboards to ASCII. */
export function normalizeDigits(s: string): string {
  return s
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٫,]/g, '.')
    .replace(/[٬\s]/g, '');
}

export function Field({ label, error, hint, ...input }: TextInputProps & { label: string; error?: string | null; hint?: string }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        placeholderTextColor={colors.textSubtle}
        style={[styles.input, error ? styles.inputError : null, input.multiline && { minHeight: 84, textAlignVertical: 'top' }]}
        {...input}
      />
      {error ? <Text style={styles.errorText}>{error}</Text> : hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

/** Money input: numeric keyboard, Arabic digits accepted, currency suffix. */
export function MoneyField({
  label,
  value,
  onChangeText,
  error,
  hint,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  error?: string | null;
  hint?: string;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <View style={[styles.input, styles.moneyRow, error ? styles.inputError : null]}>
        <TextInput
          value={value}
          onChangeText={(v) => onChangeText(normalizeDigits(v))}
          keyboardType="decimal-pad"
          placeholder="0.00"
          placeholderTextColor={colors.textSubtle}
          style={styles.moneyInput}
        />
        <Text style={styles.moneySuffix}>ج.م</Text>
      </View>
      {error ? <Text style={styles.errorText}>{error}</Text> : hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

export function Badge({ label, tone = 'neutral' }: { label: string; tone?: 'neutral' | 'success' | 'danger' | 'info' | 'warning' }) {
  const map = {
    neutral: [colors.badgeBg, colors.textMuted],
    success: [colors.successBg, colors.success],
    danger: [colors.dangerBg, colors.danger],
    info: [colors.infoBg, colors.info],
    warning: [colors.accentSoft, colors.accent],
  } as const;
  const [bg, fg] = map[tone];
  return (
    <View style={[styles.badge, { backgroundColor: bg }]}>
      <Text style={[styles.badgeText, { color: fg }]}>{label}</Text>
    </View>
  );
}

/** Round initials avatar for persons. */
export function Avatar({ name, size = 40 }: { name: string; size?: number }) {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join('');
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: colors.primaryDark, fontWeight: '700', fontSize: size * 0.38 }}>{initials}</Text>
    </View>
  );
}

export function IconCircle({ icon, color = colors.primary, bg = colors.primarySoft, size = 40 }: { icon: IconName; color?: string; bg?: string; size?: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      <Ionicons name={icon} size={size * 0.5} color={color} />
    </View>
  );
}

export function ListRow({
  title,
  subtitle,
  right,
  left,
  onPress,
}: {
  title: string;
  subtitle?: string;
  right?: ReactNode;
  left?: ReactNode;
  onPress?: () => void;
}) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surfaceAlt }]}>
      {left}
      <View style={{ flex: 1 }}>
        <Text style={styles.rowTitle}>{title}</Text>
        {subtitle ? <Text style={styles.rowSubtitle}>{subtitle}</Text> : null}
      </View>
      {right}
      {onPress ? <Ionicons name="chevron-back" size={18} color={colors.textSubtle} /> : null}
    </Pressable>
  );
}

/** Label / value line used in summaries. */
export function KeyValue({ label, value, bold, valueColor }: { label: string; value: string; bold?: boolean; valueColor?: string }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 4, gap: spacing.md }}>
      <Text style={{ color: bold ? colors.text : colors.textMuted, flex: 1, textAlign: START, fontWeight: bold ? '700' : '400', fontSize: font.md }}>
        {label}
      </Text>
      <Text style={{ color: valueColor ?? colors.text, fontWeight: bold ? '700' : '600', fontSize: font.md }}>{value}</Text>
    </View>
  );
}

export function Divider() {
  return <View style={{ height: 1, backgroundColor: colors.border, marginVertical: spacing.xs }} />;
}

/** 0..1 progress bar. */
export function ProgressBar({ value, tone = 'primary' }: { value: number; tone?: 'primary' | 'danger' | 'accent' }) {
  const v = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  const color = tone === 'danger' ? colors.danger : tone === 'accent' ? colors.accent : colors.primary;
  return (
    <View style={{ height: 8, borderRadius: radius.pill, backgroundColor: colors.badgeBg, overflow: 'hidden' }}>
      <View style={{ width: `${v * 100}%`, height: '100%', backgroundColor: color, borderRadius: radius.pill }} />
    </View>
  );
}

export function StatCard({
  label,
  value,
  icon,
  tone = 'neutral',
  footer,
  onPress,
}: {
  label: string;
  value: string;
  icon?: IconName;
  tone?: 'neutral' | 'primary' | 'danger';
  footer?: ReactNode;
  onPress?: () => void;
}) {
  const primary = tone === 'primary';
  return (
    <Pressable onPress={onPress} disabled={!onPress} style={({ pressed }) => [styles.stat, primary && { backgroundColor: colors.primary, borderColor: colors.primary }, pressed && { opacity: 0.9 }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        {icon ? <Ionicons name={icon} size={18} color={primary ? colors.primaryText : tone === 'danger' ? colors.danger : colors.primary} /> : null}
        <Text style={{ color: primary ? colors.onPrimaryMuted : colors.textMuted, fontSize: font.sm, textAlign: START, flex: 1 }}>{label}</Text>
      </View>
      <Text style={{ color: primary ? colors.primaryText : tone === 'danger' ? colors.danger : colors.text, fontSize: font.xl, fontWeight: '800', textAlign: START }}>
        {value}
      </Text>
      {footer}
    </Pressable>
  );
}

export function QuickAction({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.quick, pressed && { opacity: 0.8 }]}>
      <IconCircle icon={icon} />
      <Text style={{ color: colors.text, fontSize: font.sm, fontWeight: '600', textAlign: 'center' }}>{label}</Text>
    </Pressable>
  );
}

/** Two-to-four option switch (tabs inside a screen). */
export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <View style={styles.segmented}>
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable key={o.value} onPress={() => onChange(o.value)} style={[styles.segment, selected && styles.segmentSelected]} accessibilityRole="tab" accessibilityState={{ selected }}>
            <Text style={{ color: selected ? colors.text : colors.textMuted, fontWeight: selected ? '700' : '500' }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Single-choice chips (radio behaviour). */
export function Choices<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={o.value}
            onPress={() => onChange(o.value)}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            style={{
              paddingVertical: spacing.sm,
              paddingHorizontal: spacing.md,
              borderRadius: radius.pill,
              borderWidth: 1,
              borderColor: selected ? colors.primary : colors.border,
              backgroundColor: selected ? colors.primarySoft : colors.surface,
            }}
          >
            <Text style={{ color: selected ? colors.primaryDark : colors.text, fontWeight: selected ? '700' : '500' }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ---------- States ----------

export function LoadingState() {
  return (
    <View style={styles.center}>
      <ActivityIndicator size="large" color={colors.primary} />
    </View>
  );
}

export function EmptyState({ title, hint, icon = 'file-tray-outline' }: { title: string; hint?: string; icon?: IconName }) {
  return (
    <View style={styles.center}>
      <IconCircle icon={icon} size={56} color={colors.textSubtle} bg={colors.badgeBg} />
      <Text style={[styles.sectionTitle, { textAlign: 'center' }]}>{title}</Text>
      {hint ? <Text style={[styles.body, styles.muted, { textAlign: 'center' }]}>{hint}</Text> : null}
    </View>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <View style={styles.center}>
      <IconCircle icon="cloud-offline-outline" size={56} color={colors.danger} bg={colors.dangerBg} />
      <Text style={[styles.body, { color: colors.danger, textAlign: 'center' }]}>{message}</Text>
      {onRetry ? <Button title="إعادة المحاولة" variant="secondary" icon="refresh" onPress={onRetry} /> : null}
    </View>
  );
}

export function Banner({ message, tone = 'danger' }: { message: string; tone?: 'danger' | 'success' | 'info' | 'warning' }) {
  const map = {
    danger: [colors.dangerBg, colors.danger, 'alert-circle-outline'],
    success: [colors.successBg, colors.success, 'checkmark-circle-outline'],
    info: [colors.infoBg, colors.info, 'information-circle-outline'],
    warning: [colors.accentSoft, colors.accent, 'warning-outline'],
  } as const;
  const [bg, fg, icon] = map[tone];
  return (
    <View style={[styles.banner, { backgroundColor: bg }]}>
      <Ionicons name={icon} size={20} color={fg} />
      <Text style={{ color: fg, fontSize: font.md, flex: 1, textAlign: START, lineHeight: 22 }}>{message}</Text>
    </View>
  );
}

/** Rebuilt when the color scheme changes (StyleSheet values are copied at creation). */
const buildStyles = () =>
  StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background, padding: spacing.lg },
  screenScroll: { flex: 1, backgroundColor: colors.background },
  screenContent: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl * 2, width: '100%', maxWidth: 760, alignSelf: 'center' },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    gap: spacing.sm,
    ...shadow,
  },
  sectionTitle: { fontSize: font.lg, fontWeight: '700', color: colors.text, textAlign: START },
  body: { fontSize: font.md, color: colors.text, textAlign: START, lineHeight: 22 },
  muted: { color: colors.textMuted },
  button: {
    backgroundColor: colors.primary,
    borderRadius: radius.md,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 50,
  },
  buttonSecondary: { backgroundColor: colors.primarySoft },
  buttonGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: colors.border },
  buttonDanger: { backgroundColor: colors.danger },
  buttonText: { fontSize: font.md, fontWeight: '700' },
  field: { gap: 6 },
  label: { fontSize: font.sm, color: colors.textMuted, textAlign: START, fontWeight: '600' },
  hint: { fontSize: font.xs, color: colors.textSubtle, textAlign: START },
  input: {
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    fontSize: font.md,
    color: colors.text,
    // With RTL enabled React Native swaps left/right, so 'left' means "start" (right in Arabic).
    textAlign: START,
    minHeight: 50,
  },
  moneyRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 0 },
  moneyInput: { flex: 1, fontSize: font.lg, fontWeight: '700', color: colors.text, textAlign: START, paddingVertical: spacing.md },
  moneySuffix: { color: colors.textMuted, fontSize: font.md, marginStart: spacing.sm },
  inputError: { borderColor: colors.danger, backgroundColor: colors.dangerBg },
  errorText: { fontSize: font.sm, color: colors.danger, textAlign: START },
  badge: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' },
  badgeText: { fontSize: font.xs, fontWeight: '700' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    paddingHorizontal: spacing.lg,
  },
  rowTitle: { fontSize: font.md, fontWeight: '700', color: colors.text, textAlign: START },
  rowSubtitle: { fontSize: font.sm, color: colors.textMuted, marginTop: 2, textAlign: START },
  stat: {
    flex: 1,
    minWidth: 150,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    gap: spacing.sm,
    ...shadow,
  },
  quick: {
    flex: 1,
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  segmented: { flexDirection: 'row', backgroundColor: colors.badgeBg, borderRadius: radius.md, padding: 4, gap: 4 },
  segment: { flex: 1, alignItems: 'center', paddingVertical: spacing.sm, borderRadius: radius.sm },
  segmentSelected: { backgroundColor: colors.surface, ...shadow },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.xl },
  banner: { borderRadius: radius.md, padding: spacing.md, flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' },
});
let styles = buildStyles();
onSchemeChange(() => {
  styles = buildStyles();
});
