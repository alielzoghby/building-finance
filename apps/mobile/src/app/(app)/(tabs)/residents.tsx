import { useState } from 'react';
import { View } from 'react-native';
import { ApartmentsList } from '@/features/people/ApartmentsList';
import { PeopleList } from '@/features/people/PeopleList';
import { Segmented } from '@/ui/components';
import { colors } from '@/ui/theme';

/** Residents tab: persons and apartments in one place. */
export default function ResidentsScreen() {
  const [view, setView] = useState<'people' | 'apartments'>('people');
  return (
    <View style={{ flex: 1, backgroundColor: colors.background, padding: 16, gap: 12 }}>
      <Segmented
        value={view}
        onChange={setView}
        options={[
          { value: 'people', label: 'الأشخاص' },
          { value: 'apartments', label: 'الشقق' },
        ]}
      />
      {view === 'people' ? <PeopleList /> : <ApartmentsList />}
    </View>
  );
}
