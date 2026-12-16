import React, { useEffect, useState } from 'react';
import { View, Text } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createStackNavigator } from '@react-navigation/stack';
import { LangScreen } from '../screens/LangScreen';
import { OnboardingScreen } from '../screens/OnboardingScreen';
import { MainScreen } from '../screens/MainScreen';
import { WalkScreen } from '../screens/WalkScreen';
import { WalkSummaryScreen } from '../screens/WalkSummaryScreen';
import { AddMarkerScreen } from '../screens/AddMarkerScreen';
import { AuthScreen } from '../screens/AuthScreen';
import { DogProfileScreen } from '../screens/DogProfileScreen';
import { ProfileScreen } from '../screens/ProfileScreen';
import { PavementTempScreen } from '../screens/PavementTempScreen';
import { HeatWarningScreen } from '../screens/HeatWarningScreen';
import { SettingsScreen } from '../screens/SettingsScreen';
import { PrivacyRadiusScreen } from '../screens/PrivacyRadiusScreen';
import AboutScreen from '../screens/AboutScreen';
import { FriendsScreen } from '../screens/FriendsScreen';
import { BlockedUsersScreen } from '../screens/BlockedUsersScreen';
import { WalksScreen } from '../screens/WalksScreen';
import { NotificationsScreen } from '../screens/NotificationsScreen';
import { MapboxTestScreen } from '../screens/MapboxTestScreen';
import { AddFriendSheet } from '../components/AddFriendSheet';
import { JoinDogSheet } from '../components/JoinDogSheet';
import { WalkRecoveryModal } from '../components/WalkRecoveryModal';
import { ReportSheetProvider } from '../components/ReportSheet';
import { Report106Provider } from '../components/Report106Sheet';
import { ToastProvider } from '../components/Toast';
import { TermsConsentProvider } from '../hooks/useTermsConsent';
import { useDeepLink } from '../hooks/useDeepLink';
import { hasOnboarded } from '../lib/onboardingFlag';
import { colors } from '../theme/tokens';
import { supabase } from '../lib/supabase';
import { navigationRef } from '../lib/navigationRef';

const Stack = createStackNavigator();

function PlaceholderScreen({ route }: any) {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface }}>
      <Text style={{ fontSize: 18, color: colors.textMuted }}>{route.name}</Text>
    </View>
  );
}

export function RootNavigator() {
  // Decide the initial screen once, before the navigator mounts: a logged-in
  // user should land straight on Main, skipping Lang/Onboarding entirely.
  const [initialRoute, setInitialRoute] = useState<'Lang' | 'Main' | null>(null);
  const { pendingFriendId, clearPendingFriend, pendingDogInvite, clearPendingDogInvite } = useDeepLink();

  useEffect(() => {
    // Вошедший — сразу на Main. Гость, уже прошедший онбординг, — тоже на Main
    // (иначе выбор языка и слайды показывались бы при каждом запуске).
    Promise.all([supabase.auth.getSession(), hasOnboarded()])
      .then(([{ data: { session } }, onboarded]) => {
        setInitialRoute(session?.user || onboarded ? 'Main' : 'Lang');
      })
      .catch(() => setInitialRoute('Lang'));
  }, []);

  if (initialRoute === null) {
    return <View style={{ flex: 1, backgroundColor: colors.surface }} />;
  }

  return (
    <View style={{ flex: 1 }}>
      <ToastProvider>
      <ReportSheetProvider>
      <Report106Provider>
      {/* Согласие с условиями (Apple 1.2): рисует экран поверх навигатора. */}
      <TermsConsentProvider>
      <NavigationContainer ref={navigationRef}>
        <Stack.Navigator
          screenOptions={{ headerShown: false, animation: 'slide_from_right' }}
          initialRouteName={initialRoute}
        >
          <Stack.Screen name="Lang" component={LangScreen} />
          <Stack.Screen name="Onboarding" component={OnboardingScreen} />
          <Stack.Screen name="DogProfile" component={DogProfileScreen} options={{ gestureEnabled: false }} />
          <Stack.Screen name="Main" component={MainScreen} />
          <Stack.Screen name="Auth"            component={AuthScreen} options={{ animation: 'slide_from_bottom', gestureEnabled: true }} />
          <Stack.Screen name="Register"         component={AuthScreen} options={{ animation: 'slide_from_bottom', gestureEnabled: true }} />
          <Stack.Screen name="HeatWarning" component={HeatWarningScreen} />
          <Stack.Screen name="PavementTemp" component={PavementTempScreen} />
          <Stack.Screen name="WalkActive" component={WalkScreen} options={{ gestureEnabled: false }} />
          <Stack.Screen name="WalkSummary" component={WalkSummaryScreen} />
          <Stack.Screen name="Search" component={PlaceholderScreen} />
          <Stack.Screen name="MarkerCreate" component={AddMarkerScreen} />
          <Stack.Screen name="RegisterPrompt"  component={AuthScreen} options={{ animation: 'slide_from_bottom', gestureEnabled: true }} />
          <Stack.Screen name="Walks" component={WalksScreen} />
          <Stack.Screen name="Alerts" component={NotificationsScreen} />
          <Stack.Screen name="About" component={AboutScreen} />
          <Stack.Screen name="Profile" component={ProfileScreen} />
          <Stack.Screen name="Friends" component={FriendsScreen} />
          <Stack.Screen name="Settings" component={SettingsScreen} />
          <Stack.Screen name="BlockedUsers" component={BlockedUsersScreen} />
          <Stack.Screen name="PrivacyRadius" component={PrivacyRadiusScreen} />
          {/* exp/mapbox, фаза 1: вход только из DevPanel */}
          <Stack.Screen name="MapboxTest" component={MapboxTestScreen} />
        </Stack.Navigator>
      </NavigationContainer>
      </TermsConsentProvider>

      <AddFriendSheet
        visible={pendingFriendId !== null}
        friendId={pendingFriendId}
        onClose={clearPendingFriend}
      />
      {/* Приглашение в совладельцы собаки (afkaf://join-dog/CODE) */}
      <JoinDogSheet
        visible={pendingDogInvite !== null}
        code={pendingDogInvite}
        onClose={clearPendingDogInvite}
      />
      <WalkRecoveryModal />
      </Report106Provider>
      </ReportSheetProvider>
      </ToastProvider>
    </View>
  );
}
