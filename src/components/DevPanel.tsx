import React, { useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Modal,
  ScrollView,
  Switch,
  Alert,
  AppState,
  AppStateStatus,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Clipboard from 'expo-clipboard';
import * as AppleAuthentication from 'expo-apple-authentication';
import { supabase } from '../lib/supabase';
import { loadHomeZone, isInsideHomeZone, HomeZone } from '../lib/privacyZone';
import {
  DEV_ASPHALT_OVERRIDE_KEY,
  DEV_VOTE_OWN_KEY,
  DEV_AUTO_FINISH_TEST_KEY,
  DEV_PARK_CHECKIN_TEST_KEY,
  DEV_PARK_PROMPT_TEST_KEY,
  DEV_HOME_PROMPT_TEST_KEY,
  DEV_STILL_WALKING_TEST_KEY,
  DEV_PROXIMITY_TEST_KEY,
  DEV_GPS_PROFILE_KEY,
  DEV_CHIP_SEASON_KEY,
  emitDevSettingsChange,
} from '../constants/dev';
import { ChipSeasonPref } from '../lib/heat';
import { getAutoFinishDiagnostics, AutoFinishDiagnostics } from '../lib/autoFinish';
import { ParkCheckinState } from '../lib/parkCheckin';
import { useParkCheckinState } from '../hooks/useParkPresence';
import { mapDebug } from '../lib/mapDebug';
import { resolveMunicipality, municipalityDataCount } from '../lib/municipality';
import { useApp } from '../hooks/useApp';
import {
  getTrackDiagnostics,
  isBackgroundTrackingAvailable,
  TrackDiagnostics,
} from '../lib/walkTracking';
import {
  isNotificationsAvailable,
  scheduleTestNotification,
  getTestLog,
  ensurePermission,
  ensureNotifChannels,
  scheduleNotif,
  presentWalkNotice,
  KIND_PARK,
  CAT_PARK,
  ACT_PARK_HERE,
  KIND_HOME,
  CAT_HOME,
  ACT_FINISH,
  ACT_KEEP,
  KIND_STILL,
  CAT_STILL,
  KIND_MARKER,
  CAT_MARKER,
  ACT_MARKER_STILL,
  ACT_MARKER_GONE,
  KIND_BIRTHDAY,
  CAT_BIRTHDAY,
  listBirthdayNotifs,
} from '../lib/notifications';
import { syncBirthdayNotifications } from '../lib/birthdayNotif';
import { syncPushToken, getPushTokenDebug, sendServerPushTest } from '../lib/pushToken';
import {
  parkText,
  homeText,
  hazardPermText,
  hazardTempText,
  stillText,
  markerText,
  birthdayText,
} from '../lib/notifText';
import { useTypography } from '../theme/fonts';
import { isMapboxAvailable, MAPBOX_TOKEN } from '../lib/mapbox';
import {
  DEFAULT_MAP_ENGINE,
  canUseMapbox,
  getMapEngineOverride,
  setMapEngineOverride,
  useMapEngine,
  type MapEngine,
} from '../lib/mapEngine';
import { navigationRef } from '../lib/navigationRef';
import { IS_DEV_VARIANT } from '../constants/appVariant';
import { colors, radii, shadows, typography } from '../theme/tokens';

// Панель только для DEV_USER_IDS (гейт — в AboutScreen, сюда без него не
// попасть; в отдельном dev-приложении APP_VARIANT=dev гейт открыт всем). Строки по-русски хардкодом — осознанное исключение из правила
// i18n: обычные пользователи этот экран не видят.

const FIRST_WALK_TIP_KEY = 'first_walk_tip_shown';       // FirstWalkTipCard.tsx
const COVERAGE_BANNER_KEY = 'afkaf_coverage_banner_dismissed'; // CoverageBanner.tsx
const VISIBILITY_KEY = 'privacy_visibility';             // SettingsScreen / WalkScreen

interface Props {
  visible: boolean;
  onClose: () => void;
}

export function DevPanel({ visible, onClose }: Props) {
  const insets = useSafeAreaInsets();
  const { t, lang, isTrusted, confirmedCount, userLocation, heatData, heatOverrideActive, realSurfaceTempC } = useApp();
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);

  const [userId, setUserId] = useState<string | null>(null);
  const [visibility, setVisibility] = useState<string | null>(null);
  const [homeRaw, setHomeRaw] = useState<Record<string, string | null>>({});
  const [homeZone, setHomeZone] = useState<HomeZone | null>(null);
  const [tempInput, setTempInput] = useState('');
  const [overrideActive, setOverrideActive] = useState<string | null>(null);
  const [voteOwn, setVoteOwn] = useState(false);
  const [mapDebugOn, setMapDebugOn] = useState(mapDebug.enabled);
  const [autoTest, setAutoTest] = useState(false);
  const [autoDiag, setAutoDiag] = useState<AutoFinishDiagnostics>(getAutoFinishDiagnostics());
  const [parkTest, setParkTest] = useState(false);
  const [parkPromptTest, setParkPromptTest] = useState(false);
  const [homePromptTest, setHomePromptTest] = useState(false);
  const [stillWalkingTest, setStillWalkingTest] = useState(false);
  const [proximityTest, setProximityTest] = useState(false);
  const [gpsEco, setGpsEco] = useState(false); // профиль GPS: true = «Эконом»
  const [chipSeasonPref, setChipSeasonPref] = useState<ChipSeasonPref>('auto'); // режим чипа температуры
  const [dogName, setDogName] = useState<string | null>(null); // для {dog} в «Показать сейчас»
  const parkState = useParkCheckinState();
  // Короткие подтверждения «сброшено/применено» по ключу строки
  const [flash, setFlash] = useState<Record<string, string>>({});
  // Трек-диагностика: снимок обновляем по таймеру, пока панель открыта, чтобы
  // в поле видеть, как капают точки от задачи и от watchPosition.
  const [track, setTrack] = useState<TrackDiagnostics>(getTrackDiagnostics());
  const [appState, setAppState] = useState<AppStateStatus>((AppState.currentState ?? 'active') as AppStateStatus);
  const [nowTick, setNowTick] = useState(Date.now());
  // Риск-чек уведомлений: лог последних нажатий по тестовой кнопке.
  const [notifLog, setNotifLog] = useState<string[]>([]);
  // Push-токен (серверные пуши): последний итог записи токена на сервер.
  const [pushDebug, setPushDebug] = useState('…');
  const [pushTest, setPushTest] = useState('');
  // №6: что стоит в расписании «С днём рождения» (момент + заголовок).
  const [birthdays, setBirthdays] = useState<{ at: number; title: string }[]>([]);
  // Линкован ли нативный модуль Sign in with Apple в этот билд. Если модуля в
  // бинарнике нет — isAvailableAsync бросает, и мы показываем «НЕТ».
  const [appleLinked, setAppleLinked] = useState<boolean | null>(null);

  useEffect(() => {
    if (!visible) return;
    // Каналы Android нужны до «Показать сейчас» из панели (WalkScreen создаёт их
    // на прогулке; здесь — чтобы тест работал и вне прогулки).
    void ensureNotifChannels({
      home: t('notif.channel.walk'),
      checkin: t('notif.channel.checkin'),
      alert: t('notif.channel.alert'),
      notify: t('notif.channel.notify'),
    });
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      setUserId(session?.user?.id ?? null);
      if (session?.user?.id) {
        const { data: dog } = await supabase
          .from('dogs')
          .select('name')
          .eq('owner_id', session.user.id)
          .limit(1)
          .maybeSingle();
        setDogName((dog?.name as string | undefined)?.trim() || null);
      }

      const entries = await AsyncStorage.multiGet([
        VISIBILITY_KEY,
        'privacy_home_lat',
        'privacy_home_lng',
        'privacy_home_radius',
        DEV_ASPHALT_OVERRIDE_KEY,
        DEV_VOTE_OWN_KEY,
        DEV_AUTO_FINISH_TEST_KEY,
        DEV_PARK_CHECKIN_TEST_KEY,
        DEV_PARK_PROMPT_TEST_KEY,
        DEV_HOME_PROMPT_TEST_KEY,
        DEV_STILL_WALKING_TEST_KEY,
        DEV_PROXIMITY_TEST_KEY,
        DEV_GPS_PROFILE_KEY,
        DEV_CHIP_SEASON_KEY,
      ]);
      const map = Object.fromEntries(entries) as Record<string, string | null>;
      setVisibility(map[VISIBILITY_KEY]);
      setHomeRaw({
        lat: map.privacy_home_lat,
        lng: map.privacy_home_lng,
        radius: map.privacy_home_radius,
      });
      setOverrideActive(map[DEV_ASPHALT_OVERRIDE_KEY]);
      setTempInput(map[DEV_ASPHALT_OVERRIDE_KEY] ?? '');
      setVoteOwn(map[DEV_VOTE_OWN_KEY] === 'true');
      setAutoTest(map[DEV_AUTO_FINISH_TEST_KEY] === 'true');
      setParkTest(map[DEV_PARK_CHECKIN_TEST_KEY] === 'true');
      setParkPromptTest(map[DEV_PARK_PROMPT_TEST_KEY] === 'true');
      setHomePromptTest(map[DEV_HOME_PROMPT_TEST_KEY] === 'true');
      setStillWalkingTest(map[DEV_STILL_WALKING_TEST_KEY] === 'true');
      setProximityTest(map[DEV_PROXIMITY_TEST_KEY] === 'true');
      setGpsEco(map[DEV_GPS_PROFILE_KEY] === 'eco');
      setChipSeasonPref(
        map[DEV_CHIP_SEASON_KEY] === 'winter' || map[DEV_CHIP_SEASON_KEY] === 'summer'
          ? map[DEV_CHIP_SEASON_KEY]
          : 'auto',
      );

      // Та же функция, что использует гейт active_walks (privacyZone.ts)
      setHomeZone(await loadHomeZone());

      // Нативный Apple-модуль: true = линкован и доступен (iOS 13+).
      try {
        setAppleLinked(await AppleAuthentication.isAvailableAsync());
      } catch {
        setAppleLinked(false);
      }

      // Текущее рантайм-состояние оверлея карты (env-дефолт или сохранённое).
      setMapDebugOn(mapDebug.enabled);

      setNotifLog(await getTestLog());
      setBirthdays(await listBirthdayNotifs());
      setPushDebug(await getPushTokenDebug());
    })();
  }, [visible]);

  // Живой опрос трек-диагностики, только пока панель открыта.
  useEffect(() => {
    if (!visible) return;
    setTrack(getTrackDiagnostics());
    setAutoDiag(getAutoFinishDiagnostics());
    // SDK 58: currentState может быть null до первого события — считаем «активно».
    setAppState((AppState.currentState ?? 'active') as AppStateStatus);
    const id = setInterval(() => {
      setTrack(getTrackDiagnostics());
      setAutoDiag(getAutoFinishDiagnostics());
      setNowTick(Date.now());
      getTestLog().then(setNotifLog);
    }, 1000);
    const sub = AppState.addEventListener('change', setAppState);
    return () => {
      clearInterval(id);
      sub.remove();
    };
  }, [visible]);

  function showFlash(key: string, text: string) {
    setFlash((prev) => ({ ...prev, [key]: text }));
    setTimeout(() => {
      setFlash((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }, 1500);
  }

  async function copyUserId() {
    if (!userId) return;
    await Clipboard.setStringAsync(userId);
    showFlash('uid', 'скопировано');
  }

  async function applyTempOverride() {
    const n = Number(tempInput.replace(',', '.'));
    if (!Number.isFinite(n)) {
      showFlash('temp', 'не число');
      return;
    }
    await AsyncStorage.setItem(DEV_ASPHALT_OVERRIDE_KEY, String(n));
    setOverrideActive(String(n));
    emitDevSettingsChange();
    showFlash('temp', 'применено');
  }

  async function resetTempOverride() {
    await AsyncStorage.removeItem(DEV_ASPHALT_OVERRIDE_KEY);
    setOverrideActive(null);
    setTempInput('');
    emitDevSettingsChange();
    showFlash('temp', 'сброшено');
  }

  async function resetKey(storageKey: string, flashKey: string) {
    await AsyncStorage.removeItem(storageKey);
    showFlash(flashKey, 'сброшено');
  }

  async function toggleVoteOwn(next: boolean) {
    setVoteOwn(next);
    if (next) await AsyncStorage.setItem(DEV_VOTE_OWN_KEY, 'true');
    else await AsyncStorage.removeItem(DEV_VOTE_OWN_KEY);
    emitDevSettingsChange();
  }

  // Пишется только dev-пользователем (панель гейтится DEV_USER_IDS), а
  // читается через getDevAutoFinishTest, который сам проверяет isDevUser.
  // Действует со следующей прогулки — детектор берёт пороги на старте.
  async function toggleAutoTest(next: boolean) {
    setAutoTest(next);
    if (next) await AsyncStorage.setItem(DEV_AUTO_FINISH_TEST_KEY, 'true');
    else await AsyncStorage.removeItem(DEV_AUTO_FINISH_TEST_KEY);
  }

  // Чек-ин на площадке: выдержка в зоне 1 мин вместо 5. Читается WalkScreen
  // через getDevParkCheckinTest на старте прогулки.
  async function toggleParkTest(next: boolean) {
    setParkTest(next);
    if (next) await AsyncStorage.setItem(DEV_PARK_CHECKIN_TEST_KEY, 'true');
    else await AsyncStorage.removeItem(DEV_PARK_CHECKIN_TEST_KEY);
  }

  // Подсказка №1 «Ты на площадке?»: порог показа 30 с вместо 3 мин. Читается
  // WalkScreen через getDevParkPromptTest на старте прогулки.
  async function toggleParkPromptTest(next: boolean) {
    setParkPromptTest(next);
    if (next) await AsyncStorage.setItem(DEV_PARK_PROMPT_TEST_KEY, 'true');
    else await AsyncStorage.removeItem(DEV_PARK_PROMPT_TEST_KEY);
  }

  // Ускорители порогов остальных уведомлений (читаются WalkScreen при старте).
  async function toggleHomePromptTest(next: boolean) {
    setHomePromptTest(next);
    if (next) await AsyncStorage.setItem(DEV_HOME_PROMPT_TEST_KEY, 'true');
    else await AsyncStorage.removeItem(DEV_HOME_PROMPT_TEST_KEY);
  }

  async function toggleStillWalkingTest(next: boolean) {
    setStillWalkingTest(next);
    if (next) await AsyncStorage.setItem(DEV_STILL_WALKING_TEST_KEY, 'true');
    else await AsyncStorage.removeItem(DEV_STILL_WALKING_TEST_KEY);
  }

  async function toggleProximityTest(next: boolean) {
    setProximityTest(next);
    if (next) await AsyncStorage.setItem(DEV_PROXIMITY_TEST_KEY, 'true');
    else await AsyncStorage.removeItem(DEV_PROXIMITY_TEST_KEY);
  }

  // Профиль GPS (эксперимент с батареей): 'eco' vs текущий. Применяется со
  // следующей прогулки (читается WalkScreen через getDevGpsProfile на старте).
  async function toggleGpsEco(next: boolean) {
    setGpsEco(next);
    if (next) await AsyncStorage.setItem(DEV_GPS_PROFILE_KEY, 'eco');
    else await AsyncStorage.removeItem(DEV_GPS_PROFILE_KEY);
  }

  // Режим чипа температуры: 'auto' (убираем ключ) / 'winter' / 'summer'.
  // Действует сразу (emitDevSettingsChange → useChipSeason перечитывает).
  // Только для DEV_USER_IDS; у обычного пользователя ключа нет и всегда 'auto'.
  async function setChipSeason(next: ChipSeasonPref) {
    setChipSeasonPref(next);
    if (next === 'auto') await AsyncStorage.removeItem(DEV_CHIP_SEASON_KEY);
    else await AsyncStorage.setItem(DEV_CHIP_SEASON_KEY, next);
    emitDevSettingsChange();
  }

  // «Показать сейчас» — настоящие уведомления (реальные кнопки/тексты/обработчики)
  // через ~1 с. Нажатие кнопки вне прогулки попадёт в лог выше (обработчик
  // сценария живёт в WalkScreen); на прогулке сработает реальное действие.
  async function showNow(fn: () => Promise<unknown>) {
    const perm = await ensurePermission();
    if (perm !== 'granted') {
      showFlash('notif', 'Нет разрешения на уведомления');
      return;
    }
    await fn();
    showFlash('notif', 'Показываем через ~1 с — заблокируй экран');
  }

  const showNowPark = () =>
    showNow(() => {
      const c = parkText(t, dogName);
      return scheduleNotif({
        kind: KIND_PARK,
        categoryId: CAT_PARK,
        sound: 'checkin',
        actions: [{ identifier: ACT_PARK_HERE, buttonTitle: t('park.notif.action') }],
        title: c.title,
        body: c.body,
        data: { parkId: 'dev-test' },
        fireInSeconds: 1,
      });
    });

  const showNowHome = () =>
    showNow(() => {
      const c = homeText(t, dogName);
      return scheduleNotif({
        kind: KIND_HOME,
        categoryId: CAT_HOME,
        sound: 'home',
        actions: [
          { identifier: ACT_FINISH, buttonTitle: t('home.notif.finish') },
          { identifier: ACT_KEEP, buttonTitle: t('home.notif.keep') },
        ],
        title: c.title,
        body: c.body,
        fireInSeconds: 1,
      });
    });

  // №3 постоянная опасная метка — без кнопок.
  const showNowHazard = () =>
    showNow(() => {
      const c = hazardPermText(t, dogName, 'danger', 50);
      return presentWalkNotice(c.title, c.body, 'alert');
    });

  // №3 ВРЕМЕННАЯ опасная метка — предупреждение С кнопками-голосом.
  const showNowHazardVote = () =>
    showNow(() => {
      const c = hazardTempText(t, dogName, 'danger', 50, 10 * 60_000);
      return scheduleNotif({
        kind: KIND_MARKER,
        categoryId: CAT_MARKER,
        sound: 'alert',
        actions: [
          { identifier: ACT_MARKER_STILL, buttonTitle: t('marker.notif.still') },
          { identifier: ACT_MARKER_GONE, buttonTitle: t('marker.notif.gone') },
        ],
        title: c.title,
        body: c.body,
        data: { markerId: 'dev-test' },
        fireInSeconds: 1,
      });
    });

  const showNowStill = () =>
    showNow(() => {
      const c = stillText(t, 2 * 60 * 60_000);
      return scheduleNotif({
        kind: KIND_STILL,
        categoryId: CAT_STILL,
        sound: 'home',
        actions: [
          { identifier: ACT_FINISH, buttonTitle: t('home.notif.finish'), opensApp: true },
          { identifier: ACT_KEEP, buttonTitle: t('home.notif.keep') },
        ],
        title: c.title,
        body: c.body,
        fireInSeconds: 1,
      });
    });

  const showNowMarker = () =>
    showNow(() => {
      const c = markerText(t, 'forbidden');
      return scheduleNotif({
        kind: KIND_MARKER,
        categoryId: CAT_MARKER,
        sound: 'alert',
        actions: [
          { identifier: ACT_MARKER_STILL, buttonTitle: t('marker.notif.still') },
          { identifier: ACT_MARKER_GONE, buttonTitle: t('marker.notif.gone') },
        ],
        title: c.title,
        body: c.body,
        data: { markerId: 'dev-test' },
        fireInSeconds: 1,
      });
    });

  // №6 «С днём рождения» — тот же текст/звук/канал, что и в расписании.
  const showNowBirthday = () =>
    showNow(() => {
      const c = birthdayText(t, dogName ?? 'Rex', 3);
      return scheduleNotif({
        kind: KIND_BIRTHDAY,
        categoryId: CAT_BIRTHDAY,
        sound: 'notify',
        title: c.title,
        body: c.body,
        data: { dogId: 'dev-test' },
        fireInSeconds: 1,
      });
    });

  async function resyncBirthdays() {
    await syncBirthdayNotifications(t);
    setBirthdays(await listBirthdayNotifs());
    showFlash('birthday', 'Расписание пересобрано');
  }

  async function toggleMapDebug(next: boolean) {
    setMapDebugOn(next);
    await mapDebug.setEnabled(next); // применяется сразу + persist, без перезапуска
  }

  async function runNotifTest(seconds: number) {
    const res = await scheduleTestNotification(seconds);
    const msg =
      res === 'ok'
        ? `Запланировано на +${seconds} с — заблокируй экран`
        : res === 'denied'
          ? 'Нет разрешения на уведомления'
          : 'Модуль уведомлений не в этой сборке';
    showFlash('notif', msg);
  }

  // Панель — Modal поверх About: сначала закрываем её, потом открываем экран,
  // иначе он окажется под модалкой.
  // Переключатель карты: по умолчанию → Mapbox → старая → по умолчанию.
  const mapEngine = useMapEngine();
  const [mapOverride, setMapOverride] = useState<MapEngine | null>(getMapEngineOverride());
  function cycleMapEngine() {
    const next: MapEngine | null = mapOverride == null ? 'mapbox' : mapOverride === 'mapbox' ? 'apple' : null;
    setMapOverride(next);
    void setMapEngineOverride(next);
  }

  function openMapboxTest() {
    onClose();
    if (navigationRef.isReady()) navigationRef.navigate('MapboxTest' as never);
  }

  // Живой индикатор домашней зоны — та же формула, что в гейте active_walks
  const zoneStatus =
    homeZone == null
      ? 'дом не задан'
      : userLocation == null
        ? 'нет текущей позиции'
        : isInsideHomeZone(userLocation.latitude, userLocation.longitude, homeZone)
          ? 'внутри домашней зоны'
          : 'вне зоны';

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <View style={styles.header}>
          <Text style={styles.title}>🛠 Dev-панель</Text>
          <TouchableOpacity
            onPress={onClose}
            style={styles.closeBtn}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          >
            <Text style={styles.closeTxt}>✕</Text>
          </TouchableOpacity>
        </View>

        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 32 }]}
          showsVerticalScrollIndicator={false}
        >
          {/* ── Инфо ── */}
          <Text style={styles.sectionTitle}>Инфо</Text>
          <View style={styles.card}>
            <Text style={styles.rowLabel}>user.id (тап — копировать)</Text>
            <TouchableOpacity onPress={copyUserId} activeOpacity={0.7}>
              <Text style={styles.mono}>{userId ?? '—'}</Text>
            </TouchableOpacity>
            {flash.uid && <Text style={styles.flash}>{flash.uid}</Text>}

            <InfoRow label="visibility" value={visibility ?? 'friends (default, ключа нет)'} />
            <InfoRow
              label="trust (get_trust_status)"
              value={`${isTrusted ? 'trusted' : 'beginner'} · confirmed: ${confirmedCount}`}
            />
            <InfoRow
              label="privacy_home_lat/lng/radius"
              value={`${homeRaw.lat ?? '—'} / ${homeRaw.lng ?? '—'} / ${homeRaw.radius ?? '—'}`}
            />
            {/* Что реально применилось к температурной логике — единственный
                способ увидеть в поле, сработал оверрайд или нет. Значение
                берётся из того же heatData, что кормит виджет, слайдер и
                интерцепт HeatWarning. */}
            <InfoRow
              label="Effective temp"
              value={
                heatOverrideActive
                  ? `${heatData.surface_est_c}°C (override active · real ${realSurfaceTempC ?? '—'}°C) · ${heatData.status}`
                  : `${heatData.surface_est_c}°C (override off) · ${heatData.status}`
              }
              highlight
            />
            <InfoRow label="СЕЙЧАС" value={zoneStatus} highlight />
          </View>

          {/* ── Трек-диагностика ── */}
          <Text style={styles.sectionTitle}>Трек-диагностика</Text>
          <View style={styles.card}>
            <InfoRow
              label="ExpoTaskManager в билде"
              value={isBackgroundTrackingAvailable ? 'да' : 'НЕТ (fallback watchPosition)'}
              highlight={!isBackgroundTrackingAvailable}
            />
            <InfoRow
              label="AppleAuthentication в билде"
              value={appleLinked == null ? '…' : appleLinked ? 'да' : 'НЕТ (модуль не в билде)'}
              highlight={appleLinked === false}
            />
            <InfoRow
              label="Фоновая задача запущена"
              value={
                track.taskStarted == null
                  ? '— (прогулка не начата)'
                  : track.taskStarted
                    ? 'да'
                    : 'НЕТ'
              }
              highlight={track.taskStarted === false}
            />
            {track.lastStartError != null && (
              <InfoRow label="Ошибка старта" value={track.lastStartError} highlight />
            )}
            <InfoRow
              label="Точек от задачи / от watchPosition"
              value={`${track.taskFixCount} / ${track.watchFixCount}`}
              highlight
            />
            <InfoRow
              label="Последняя от задачи"
              value={formatAgo(track.taskLastAt, nowTick)}
            />
            <InfoRow
              label="Последняя от watchPosition"
              value={formatAgo(track.watchLastAt, nowTick)}
            />
            <InfoRow label="AppState" value={appState} />
            <Text style={styles.note}>
              Синяя плашка iOS = фон реально пишет через задачу. Если точки идут
              только от watchPosition — фон не работает, трек рвётся при
              сворачивании и остановке на месте.
            </Text>
          </View>

          {/* ── Профиль GPS (эксперимент с батареей) ── */}
          <Text style={styles.sectionTitle}>Профиль GPS</Text>
          <View style={styles.card}>
            <View style={styles.switchRow}>
              <Text style={styles.rowLabelFlex}>Эконом (High / 10 м)</Text>
              <Switch
                value={gpsEco}
                onValueChange={toggleGpsEco}
                trackColor={{ true: colors.primary, false: colors.border }}
              />
            </View>
            <Text style={styles.note}>
              Выкл = текущий профиль (BestForNavigation / 5 м). Вкл = Эконом
              (Accuracy.High / 10 м). Применяется со следующей прогулки. В итогах
              прогулки для dev — строка «профиль · принято/получено точек». Только
              для DEV_USER_IDS.
            </Text>
          </View>

          {/* ── Чип температуры ── */}
          <Text style={styles.sectionTitle}>Чип температуры</Text>
          <View style={styles.card}>
            <View style={styles.tempRow}>
              {(['auto', 'winter', 'summer'] as ChipSeasonPref[]).map((opt) => {
                const active = chipSeasonPref === opt;
                const label = opt === 'auto' ? 'Авто' : opt === 'winter' ? 'Зима' : 'Лето';
                return (
                  <TouchableOpacity
                    key={opt}
                    style={[active ? styles.btnPrimary : styles.btnGhost, { flex: 1 }]}
                    onPress={() => setChipSeason(opt)}
                    activeOpacity={0.8}
                  >
                    <Text style={active ? styles.btnPrimaryTxt : styles.btnGhostTxt}>{label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <Text style={styles.note}>
              Авто = по максимуму асфальта за 24 ч с гистерезисом. Зима = значок
              погоды + температура воздуха, Лето = асфальт + статус опасности.
              Действует сразу. Только для DEV_USER_IDS, не сохраняется для обычных.
            </Text>
            <Text style={styles.note}>
              Опасность важнее: при текущем статусе «Осторожно»/«Опасно» чип всегда
              летний — оверрайд «Зима» этого не перебивает.
            </Text>
          </View>

          {/* ── Автозавершение прогулки ── */}
          <Text style={styles.sectionTitle}>Автозавершение прогулки</Text>
          <View style={styles.card}>
            <InfoRow label="Детектор" value={formatAutoDiag(autoDiag)} highlight={autoDiag.firedAt != null} />
            <View style={styles.switchRow}>
              <Text style={styles.rowLabelFlex}>Тест: порог 1 мин</Text>
              <Switch
                value={autoTest}
                onValueChange={toggleAutoTest}
                trackColor={{ true: colors.primary, false: colors.border }}
              />
            </View>
            <Text style={styles.note}>
              Вместо 20 мин (дом) / 30 / 60 мин (неподвижность) — 1 мин.
              Применяется со следующей прогулки. Только для DEV_USER_IDS.
            </Text>
          </View>

          {/* ── Чек-ин на площадке ── */}
          <Text style={styles.sectionTitle}>Чек-ин на площадке</Text>
          <View style={styles.card}>
            <InfoRow label="Состояние" value={formatParkState(parkState)} highlight={parkState.checkedIn} />
            <View style={styles.switchRow}>
              <Text style={styles.rowLabelFlex}>Тест: порог 1 мин</Text>
              <Switch
                value={parkTest}
                onValueChange={toggleParkTest}
                trackColor={{ true: colors.primary, false: colors.border }}
              />
            </View>
            <View style={styles.switchRow}>
              <Text style={styles.rowLabelFlex}>Тест: подсказка 30 с</Text>
              <Switch
                value={parkPromptTest}
                onValueChange={toggleParkPromptTest}
                trackColor={{ true: colors.primary, false: colors.border }}
              />
            </View>
            <Text style={styles.note}>
              Авто-чек-ин после 1 мин в зоне dog_park (40 м) вместо 5 мин.
              «Подсказка 30 с» — уведомление №1 «Ты на площадке?» через 30 с вместо
              3 мин. Применяется со следующей прогулки. Только для DEV_USER_IDS.
            </Text>
          </View>

          {/* ── Уведомления (риск-чек) ── */}
          <Text style={styles.sectionTitle}>Уведомления</Text>
          <View style={styles.card}>
            <InfoRow
              label="expo-notifications в билде"
              value={isNotificationsAvailable ? 'да' : 'НЕТ (модуль не в билде)'}
              highlight={!isNotificationsAvailable}
            />
            <InfoRow label="Push-токен" value={pushDebug} />
            <TouchableOpacity
              style={styles.btnPrimary}
              onPress={async () => {
                setPushDebug('запрашиваю…');
                await syncPushToken(lang, true);
                setPushDebug(await getPushTokenDebug());
              }}
              activeOpacity={0.8}
            >
              <Text style={styles.btnPrimaryTxt}>Получить push-токен заново</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.btnPrimary}
              onPress={async () => {
                setPushTest('отправляю… (до 10 с)');
                setPushTest(await sendServerPushTest());
              }}
              activeOpacity={0.8}
            >
              <Text style={styles.btnPrimaryTxt}>Тест серверного пуша (себе)</Text>
            </TouchableOpacity>
            {pushTest !== '' && <Text style={styles.flash}>{pushTest}</Text>}
            <View style={styles.tempRow}>
              <TouchableOpacity
                style={[styles.btnPrimary, { flex: 1 }]}
                onPress={() => runNotifTest(10)}
                activeOpacity={0.8}
              >
                <Text style={styles.btnPrimaryTxt}>Тест (10 с)</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btnPrimary, { flex: 1 }]}
                onPress={() => runNotifTest(60)}
                activeOpacity={0.8}
              >
                <Text style={styles.btnPrimaryTxt}>Тест (60 с)</Text>
              </TouchableOpacity>
            </View>
            {flash.notif && <Text style={styles.flash}>{flash.notif}</Text>}
            <Text style={styles.note}>
              Через 10 / 60 с — локальное уведомление с кнопкой «Я здесь» (не
              открывает приложение, не требует разблокировки). 60 с — чтобы успеть
              начать прогулку и убрать телефон. Заблокируй экран и нажми кнопку:
              строка в логе покажет время уведомления, время обработки, AppState и
              источник (слушатель / getLast при запуске) — так видно, сработало ли
              сразу в фоне или только при открытии. Плюс Alert при открытии.
            </Text>
            {notifLog.length > 0 && (
              <>
                <Text style={styles.rowLabel}>Последние нажатия</Text>
                {notifLog.map((line, i) => (
                  <Text key={i} style={styles.mono}>{line}</Text>
                ))}
              </>
            )}
          </View>

          {/* ── Уведомления: тест сценариев ── */}
          <Text style={styles.sectionTitle}>Уведомления: сценарии</Text>
          <View style={styles.card}>
            <View style={styles.switchRow}>
              <Text style={styles.rowLabelFlex}>№2 «Уже дома?» — 30 с</Text>
              <Switch
                value={homePromptTest}
                onValueChange={toggleHomePromptTest}
                trackColor={{ true: colors.primary, false: colors.border }}
              />
            </View>
            <View style={styles.switchRow}>
              <Text style={styles.rowLabelFlex}>№4 «Всё ещё гуляешь?» — 2 мин</Text>
              <Switch
                value={stillWalkingTest}
                onValueChange={toggleStillWalkingTest}
                trackColor={{ true: colors.primary, false: colors.border }}
              />
            </View>
            <View style={styles.switchRow}>
              <Text style={styles.rowLabelFlex}>№3/№5 радиус — 150 м</Text>
              <Switch
                value={proximityTest}
                onValueChange={toggleProximityTest}
                trackColor={{ true: colors.primary, false: colors.border }}
              />
            </View>
            <Text style={styles.note}>
              Ускорители читаются при старте прогулки (№1 «подсказка 30 с» — выше, в
              «Чек-ин на площадке»). «Показать сейчас» шлёт настоящее уведомление
              через ~1 с для проверки текстов и кнопок; реальное действие кнопки —
              на самой прогулке (вне прогулки нажатие попадёт в лог риск-чека).
            </Text>
            <View style={styles.tempRow}>
              <TouchableOpacity style={[styles.btnPrimary, { flex: 1 }]} onPress={showNowPark} activeOpacity={0.8}>
                <Text style={styles.btnPrimaryTxt}>№1 сейчас</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.btnPrimary, { flex: 1 }]} onPress={showNowHome} activeOpacity={0.8}>
                <Text style={styles.btnPrimaryTxt}>№2 сейчас</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.btnPrimary, { flex: 1 }]} onPress={showNowHazard} activeOpacity={0.8}>
                <Text style={styles.btnPrimaryTxt}>№3 сейчас</Text>
              </TouchableOpacity>
            </View>
            <View style={[styles.tempRow, { marginTop: 8 }]}>
              <TouchableOpacity style={[styles.btnPrimary, { flex: 1 }]} onPress={showNowStill} activeOpacity={0.8}>
                <Text style={styles.btnPrimaryTxt}>№4 сейчас</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.btnPrimary, { flex: 1 }]} onPress={showNowMarker} activeOpacity={0.8}>
                <Text style={styles.btnPrimaryTxt}>№5 сейчас</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.btnPrimary, { flex: 1 }]} onPress={showNowHazardVote} activeOpacity={0.8}>
                <Text style={styles.btnPrimaryTxt}>№3 врем.</Text>
              </TouchableOpacity>
            </View>
            {flash.notif && <Text style={styles.flash}>{flash.notif}</Text>}
          </View>

          {/* ── №6 «С днём рождения» ── */}
          <Text style={styles.sectionTitle}>Уведомления: день рождения</Text>
          <View style={styles.card}>
            <TouchableOpacity style={styles.btnPrimary} onPress={showNowBirthday} activeOpacity={0.8}>
              <Text style={styles.btnPrimaryTxt}>Тест: день рождения (показать сейчас)</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.btnPrimary, { marginTop: 8 }]} onPress={resyncBirthdays} activeOpacity={0.8}>
              <Text style={styles.btnPrimaryTxt}>Пересобрать расписание</Text>
            </TouchableOpacity>
            {flash.birthday && <Text style={styles.flash}>{flash.birthday}</Text>}
            {flash.notif && <Text style={styles.flash}>{flash.notif}</Text>}
            <Text style={styles.rowLabel}>В расписании: {birthdays.length}</Text>
            {birthdays.map((b, i) => (
              <Text key={i} style={styles.mono}>
                {b.at ? new Date(b.at).toLocaleString('ru-RU') : '—'} · {b.title}
              </Text>
            ))}
            <Text style={styles.note}>
              «Показать сейчас» — настоящий текст/звук/канал через ~1 с (кличка первой
              собаки). В расписании — только собаки с точной датой, по 2 ближайших дня
              рождения в 10:00 (29.02 → 28.02 в невисокосный год).
            </Text>
          </View>

          {/* ── Оверрайды ── */}
          <Text style={styles.sectionTitle}>Оверрайды</Text>
          <View style={styles.card}>
            <Text style={styles.rowLabel}>
              Температура асфальта, °C{overrideActive != null ? `  (активен: ${overrideActive})` : ''}
            </Text>
            <View style={styles.tempRow}>
              <TextInput
                style={styles.tempInput}
                value={tempInput}
                onChangeText={setTempInput}
                keyboardType="numeric"
                placeholder="напр. 47"
                placeholderTextColor={colors.textSoft}
              />
              <TouchableOpacity style={styles.btnPrimary} onPress={applyTempOverride} activeOpacity={0.8}>
                <Text style={styles.btnPrimaryTxt}>Применить</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.btnGhost} onPress={resetTempOverride} activeOpacity={0.8}>
                <Text style={styles.btnGhostTxt}>Сбросить</Text>
              </TouchableOpacity>
            </View>
            {flash.temp && <Text style={styles.flash}>{flash.temp}</Text>}
          </View>

          {/* ── Сбросы ── */}
          <Text style={styles.sectionTitle}>Сбросы</Text>
          <View style={styles.card}>
            <ResetRow
              label="FirstWalkTipCard (first_walk_tip_shown)"
              flash={flash.tip}
              onPress={() => resetKey(FIRST_WALK_TIP_KEY, 'tip')}
            />
            <ResetRow
              label="CoverageBanner (afkaf_coverage_banner_dismissed)"
              flash={flash.banner}
              onPress={() => resetKey(COVERAGE_BANNER_KEY, 'banner')}
            />
            <Text style={styles.note}>
              Онбординг: флага в AsyncStorage нет — слайды гейтятся сессией
              (RootNavigator: залогинен → сразу Main). Чтобы увидеть их заново —
              выйди из аккаунта.
            </Text>
          </View>

          {/* ── Trust-тест ── */}
          <Text style={styles.sectionTitle}>Trust-тест</Text>
          <View style={styles.card}>
            <View style={styles.switchRow}>
              <Text style={styles.rowLabelFlex}>Голосовать за свои метки</Text>
              <Switch
                value={voteOwn}
                onValueChange={toggleVoteOwn}
                trackColor={{ true: colors.primary, false: colors.border }}
              />
            </View>
            <Text style={styles.note}>
              Убирает клиентский гейт isOwnMarker в MarkerCallout (только
              для DEV_USER_IDS). Серверная логика не тронута.
            </Text>
          </View>

          {/* ── Тест мэрии ── */}
          <Text style={styles.sectionTitle}>Тест мэрии</Text>
          <View style={styles.card}>
            <TouchableOpacity style={styles.btnPrimary} onPress={runMunicipalityTest} activeOpacity={0.8}>
              <Text style={styles.btnPrimaryTxt}>Прогнать resolveMunicipality (3 точки)</Text>
            </TouchableOpacity>
            <Text style={styles.note}>
              Бат-Ям центр, граница Бат-Ям/Холон, море. Показывает и число городов в
              municipalities.json (0 = полигоны ещё не сгенерированы).
            </Text>
          </View>

          {/* ── Отладка карты ── */}
          <Text style={styles.sectionTitle}>Отладка карты</Text>
          <View style={styles.card}>
            <View style={styles.switchRow}>
              <Text style={styles.rowLabelFlex}>Map debug overlay</Text>
              <Switch
                value={mapDebugOn}
                onValueChange={toggleMapDebug}
                trackColor={{ true: colors.primary, false: colors.border }}
              />
            </View>
            <Text style={styles.note}>
              Диагностический оверлей карты (RC / PAD / ANIM / DATA) на Map и Walk.
              Меняется сразу, без перезапуска. Виден только dev-пользователю.
            </Text>
          </View>

          {/* ── Mapbox (feat/mapbox) ── */}
          <Text style={styles.sectionTitle}>Mapbox</Text>
          <View style={styles.card}>
            <InfoRow label="Приложение" value={IS_DEV_VARIANT ? 'afkaf dev (APP_VARIANT=dev)' : 'обычное'} />
            <InfoRow
              label="Нативный модуль Mapbox в сборке"
              value={isMapboxAvailable ? 'ДА' : 'НЕТ'}
              highlight={isMapboxAvailable}
            />
            <InfoRow label="EXPO_PUBLIC_MAPBOX_TOKEN" value={MAPBOX_TOKEN ? 'задан' : 'НЕ задан'} />
            <InfoRow
              label="Карта на экранах сейчас"
              value={mapEngine === 'mapbox' ? 'Mapbox' : 'старая (Apple Maps)'}
              highlight={mapEngine === 'mapbox'}
            />
            <InfoRow
              label="Выбор в DevPanel"
              value={mapOverride == null ? `как в сборке (${DEFAULT_MAP_ENGINE})` : mapOverride === 'mapbox' ? 'Mapbox' : 'старая'}
            />
            <TouchableOpacity
              style={[styles.btnPrimary, !canUseMapbox && { opacity: 0.4 }]}
              onPress={cycleMapEngine}
              activeOpacity={0.8}
              disabled={!canUseMapbox}
            >
              <Text style={styles.btnPrimaryTxt}>Переключить карту</Text>
            </TouchableOpacity>
            <Text style={styles.note}>
              Действует сразу, только на этом телефоне. Пока ни один экран не перенесён —
              переключатель ничего не меняет на вид. Недоступен, если в сборке нет Mapbox
              или не задан токен.
            </Text>
            <TouchableOpacity style={styles.btnPrimary} onPress={openMapboxTest} activeOpacity={0.8}>
              <Text style={styles.btnPrimaryTxt}>Открыть тестовый экран Mapbox</Text>
            </TouchableOpacity>
            <Text style={styles.note}>
              Метки и вода одним слоем, кластеры, своя позиция, логотип. Остальные
              экраны по-прежнему на react-native-maps.
            </Text>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

// Прогон resolveMunicipality на трёх фиксированных точках → Alert.
function runMunicipalityTest() {
  const points: { name: string; lat: number; lng: number; expect: string }[] = [
    { name: 'Центр Бат-Яма', lat: 32.0167, lng: 34.75, expect: 'sure bat_yam' },
    { name: 'Граница Бат-Ям/Холон', lat: 32.0135, lng: 34.762, expect: 'unsure' },
    { name: 'Море', lat: 32.02, lng: 34.7, expect: 'unsure, все 9 городов' },
  ];
  const n = municipalityDataCount();
  const lines = points.map((p) => {
    const r = resolveMunicipality(p.lat, p.lng);
    const got =
      r.status === 'sure' ? `sure ${r.cityId}` : `unsure [${r.candidates.length}] ${r.candidates.join(', ')}`;
    return `${p.name}\nждём: ${p.expect}\nполучили: ${got}`;
  });
  Alert.alert(
    `Тест мэрии · городов в данных: ${n}`,
    (n === 0 ? 'municipalities.json пуст — запусти scripts/fetch-municipalities.ts\n\n' : '') +
      lines.join('\n\n'),
  );
}

function formatTime(at: number | null): string {
  if (at == null) return '—';
  const d = new Date(at);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

function formatAutoDiag(d: AutoFinishDiagnostics): string {
  if (!d.active && d.firedAt == null) return '— (прогулка не идёт)';
  const mode = d.mode === 'home' ? 'дом' : 'неподвижность';
  const test = d.testMode ? ' · ТЕСТ 1 мин' : '';
  const reason = d.reason === 'home' ? 'дом' : d.reason === 'still' ? 'неподвижность' : '—';
  const since =
    d.mode === 'home'
      ? `снаружи был: ${d.wasOutside ? 'да' : 'нет'} · внутри с: ${formatTime(d.insideSince)}`
      : `без движения с: ${formatTime(d.stillSince)} (порог ${d.stillThresholdMs != null ? Math.round(d.stillThresholdMs / 60000) : '—'} мин)`;
  return `режим: ${mode}${test}\n${since}\nT: ${formatTime(d.firedAt)} · причина: ${reason}`;
}

function formatClockHM(at: number | null): string {
  if (at == null) return '—';
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// «в зоне площадки: <id>, с HH:MM, чек-ин: да/нет»
function formatParkState(s: ParkCheckinState): string {
  if (!s.active) return '— (прогулка не идёт или гость)';
  const head = s.parkId
    ? `в зоне площадки: ${s.parkId}, с ${formatClockHM(s.insideSince)}, чек-ин: ${s.checkedIn ? 'да' : 'нет'}`
    : 'в зоне площадки: нет';
  const extra = [
    s.checkedIn ? `отмечен с ${formatClockHM(s.checkedInAt)}${s.manual ? ' · вручную' : ''}` : null,
    s.eligibility === 'nobody' ? 'видимость: никто — авто-чек-ин выключен' : null,
    s.testMode ? 'ТЕСТ 1 мин' : null,
    s.lastError ? `ошибка: ${s.lastError}` : null,
  ].filter(Boolean);
  return extra.length ? `${head}\n${extra.join(' · ')}` : head;
}

function formatAgo(at: number | null, now: number): string {
  if (at == null) return '—';
  const sec = Math.max(0, Math.round((now - at) / 1000));
  return sec < 1 ? 'только что' : `${sec} с назад`;
}

function InfoRow({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);
  return (
    <View style={styles.infoRow}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, highlight && styles.rowValueHighlight]}>{value}</Text>
    </View>
  );
}

function ResetRow({ label, flash, onPress }: { label: string; flash?: string; onPress: () => void }) {
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);
  return (
    <View style={styles.resetRow}>
      <Text style={styles.rowLabelFlex}>{label}</Text>
      {flash ? (
        <Text style={styles.flash}>{flash}</Text>
      ) : (
        <TouchableOpacity style={styles.btnGhost} onPress={onPress} activeOpacity={0.8}>
          <Text style={styles.btnGhostTxt}>Сбросить</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

const makeStyles = (ty: ReturnType<typeof useTypography>) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  title: { ...ty.variants.h2, color: colors.ink },
  closeBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeTxt: { fontSize: 20, fontFamily: ty.font.body, color: colors.textMuted },

  scroll: { paddingHorizontal: 20, gap: 10 },

  sectionTitle: {
    fontSize: 12,
    fontFamily: ty.font.heading,
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginTop: 10,
  },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: 16,
    gap: 10,
    ...shadows.sm,
  },

  infoRow: { gap: 2 },
  rowLabel: { ...ty.variants.xs, color: colors.textMuted },
  rowLabelFlex: { ...ty.variants.sm, color: colors.ink, flex: 1 },
  rowValue: { ...ty.variants.sm, color: colors.ink },
  rowValueHighlight: { fontFamily: ty.font.heading, color: colors.primaryDark },
  mono: { ...ty.variants.mono, fontSize: 12, color: colors.ink },
  flash: { ...ty.variants.xs, color: colors.primary, fontFamily: ty.font.heading },
  note: { ...ty.variants.xs, color: colors.textMuted, lineHeight: 16 },

  tempRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tempInput: {
    flex: 1,
    height: 48,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    paddingHorizontal: 12,
    ...ty.variants.body,
    color: colors.ink,
  },
  btnPrimary: {
    height: 48,
    paddingHorizontal: 14,
    borderRadius: radii.sm,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnPrimaryTxt: { fontSize: 13, fontFamily: ty.font.heading, color: colors.white },
  btnGhost: {
    height: 48,
    paddingHorizontal: 14,
    borderRadius: radii.sm,
    borderWidth: 1.5,
    borderColor: colors.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnGhostTxt: { fontSize: 13, fontFamily: ty.font.bodyBold, color: colors.ink },

  resetRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
});
