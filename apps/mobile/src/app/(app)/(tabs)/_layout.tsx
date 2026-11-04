import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router';
import type { ComponentProps } from 'react';
import type { ColorValue } from 'react-native';
import { colors } from '@/ui/theme';

type Icon = ComponentProps<typeof Ionicons>['name'];
const icon =
  (name: Icon, active: Icon) =>
  ({ color, focused, size }: { color: ColorValue; focused: boolean; size: number }) => (
    <Ionicons name={focused ? active : name} size={size} color={color as string} />
  );

export default function TabsLayout() {
  return (
    <Tabs
      screenOptions={{
        headerTitleAlign: 'center',
        headerStyle: { backgroundColor: colors.surface },
        headerTitleStyle: { fontWeight: '700' },
        headerShadowVisible: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textSubtle,
        tabBarLabelStyle: { fontSize: 12, fontWeight: '600' },
        tabBarStyle: { borderTopColor: colors.border, height: 64, paddingBottom: 8, paddingTop: 6 },
        sceneStyle: { backgroundColor: colors.background },
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'الرئيسية', tabBarIcon: icon('home-outline', 'home') }} />
      <Tabs.Screen name="collections" options={{ title: 'التحصيل', tabBarIcon: icon('cash-outline', 'cash') }} />
      <Tabs.Screen name="expenses" options={{ title: 'الشهور', tabBarIcon: icon('calendar-outline', 'calendar') }} />
      <Tabs.Screen name="residents" options={{ title: 'السكان', tabBarIcon: icon('people-outline', 'people') }} />
      <Tabs.Screen name="more" options={{ title: 'المزيد', tabBarIcon: icon('grid-outline', 'grid') }} />
    </Tabs>
  );
}
