import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { createElement, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { formatDate } from '@/lib/format';
import { Ionicons } from './components';
import { colors, font, radius, spacing, START, currentScheme } from './theme';

const pad = (n: number) => String(n).padStart(2, '0');
const toIso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromIso = (s: string) => new Date(`${s}T12:00:00`);

/**
 * Calendar date picker that reads/writes "YYYY-MM-DD".
 * Native: system date picker. Web: the browser's <input type="date">.
 */
export function DateField({
  label,
  value,
  onChange,
  max,
  min,
  error,
}: {
  label: string;
  value: string;
  onChange: (iso: string) => void;
  max?: string;
  min?: string;
  error?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const box = {
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: error ? colors.danger : colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    minHeight: 50,
  };

  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: font.sm, color: colors.textMuted, textAlign: START, fontWeight: '600' }}>{label}</Text>
      {Platform.OS === 'web' ? (
        createElement('input', {
          type: 'date',
          value,
          max,
          min,
          onChange: (e: { target: { value: string } }) => e.target.value && onChange(e.target.value),
          style: {
            ...box,
            fontSize: font.md,
            fontFamily: 'inherit',
            color: colors.text,
            direction: 'rtl',
            outline: 'none',
            colorScheme: currentScheme(),
          },
        })
      ) : (
        <>
          <Pressable onPress={() => setOpen(true)} style={[box, { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]}>
            <Text style={{ fontSize: font.md, color: colors.text }}>{formatDate(value)}</Text>
            <Ionicons name="calendar-outline" size={20} color={colors.primary} />
          </Pressable>
          {open ? (
            <DateTimePicker
              value={fromIso(value)}
              mode="date"
              maximumDate={max ? fromIso(max) : undefined}
              minimumDate={min ? fromIso(min) : undefined}
              onChange={(event: DateTimePickerEvent, d?: Date) => {
                setOpen(Platform.OS === 'ios');
                if (event.type === 'set' && d) onChange(toIso(d));
              }}
            />
          ) : null}
        </>
      )}
      {error ? <Text style={{ fontSize: font.sm, color: colors.danger, textAlign: START }}>{error}</Text> : null}
    </View>
  );
}
