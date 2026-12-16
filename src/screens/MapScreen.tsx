import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Alert,
  Animated,
  Easing,
  Dimensions,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import MapView, { PROVIDER_DEFAULT, MarkerAnimated, MapPressEvent } from 'react-native-maps';
import * as Location from 'expo-location';
import { Menu, Bell, SlidersHorizontal, MapPinPlusInside } from 'lucide-react-native';
import { useApp } from '../hooks/useApp';
import { useTypography, FontRole } from '../theme/fonts';
import { colors, radii, shadows, heatVis } from '../theme/tokens';
import { WalkSlider } from '../components/WalkSlider';
import { WalkDogChip } from '../components/WalkDogChip';
import { MarkerFilterSheet, RadiusFilter } from '../components/MarkerFilterSheet';
import { MarkerCallout } from '../components/MarkerCallout';
import { FriendCallout } from '../components/FriendCallout';
import { FriendWalkerMarker, FRIEND_PIN_HIDE_MS } from '../components/FriendWalkerMarker';
import { UserLocationMarker, UserLocationMarkerAndroid } from '../components/UserLocationMarker';
import { MapMarkerIcon } from '../components/MapMarkerIcon';
import { useMapMarkers } from '../hooks/useMapMarkers';
import { useHeading } from '../hooks/useHeading';
import { useSmoothedPosition } from '../hooks/useSmoothedPosition';
import { useCalloutAnchor } from '../hooks/useCalloutAnchor';
import { useNearbyDogs } from '../hooks/useNearbyDogs';
import { useBlocks } from '../hooks/useBlocks';
import { useFriends } from '../hooks/useFriends';
import { sendFriendRequest } from '../lib/friendships';
import { LocateButton } from '../components/LocateButton';
import { HeatChip, heatChipA11yLabel } from '../components/HeatChip';
import { ShareProfileSheet } from '../components/ShareProfileSheet';
import NearbyDogsSheet from '../components/NearbyDogsSheet';
import { mapAttributionInsets, MapAttributionInsets } from '../lib/mapInsets';
import { CoverageBanner } from '../components/CoverageBanner';
import { LocationRequiredCard } from '../components/LocationRequiredCard';
import { filterMarkersAndWater } from '../lib/markerFilter';
import { MARKER_CONFIG, INFRA_MARKER_TYPES, nextInfraHidden } from '../lib/markerConfig';
import { selectVisiblePins, ViewportRegion } from '../lib/mapViewport';
import { isValidCoord, START_COORD, START_DELTA } from '../lib/geo';
import { mapDebug } from '../lib/mapDebug';
import { MapDebugOverlay } from '../components/MapDebugOverlay';
import { MAP_CAMERA_ZOOM_RANGE } from '../lib/mapConfig';
import { ensureLocationPermission } from '../lib/locationPermission';
import { isAccurateFix, createGlitchFilter } from '../lib/gpsQuality';
import { supabase } from '../lib/supabase';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { PrivacyChoiceSheet } from '../components/PrivacyChoiceSheet';
import { useTermsConsent } from '../hooks/useTermsConsent';
import type { Visibility } from './SettingsScreen';
import { logEvent } from '../lib/analytics';
import { getMapbox, MAPBOX_LOGO_ROW } from '../lib/mapbox';
import { useMapEngine, OLD_MAP_ALLOWED } from '../lib/mapEngine';
import { MapUnavailable } from '../components/MapUnavailable';
import { MapboxMainMap, MainMapHandle, AnimatedCoord } from '../components/mapbox/MapboxMainMap';
import { loadHomeZone, HomeZone } from '../lib/privacyZone';
import { onScreenshot } from '../lib/screenCapture';

// Стартовая позиция карты — Бат-Ям (см. START_COORD/START_DELTA в lib/geo).
// До первого GPS-фикса карта показывает этот регион; на первом фиксе один раз
// плавно центрируемся на пользователе (если он ещё не двигал карту руками),
// дальше follow-режима на главном экране нет — только кнопка «найти меня».
//
// Стабильная ссылка: инлайн-объект в initialRegion давал новый объект на каждый
// рендер, и react-native-maps на New Arch (legacy-interop) переприменял регион —
// карту откатывало к нему после каждого пинча. Константа = один и тот же объект.
const INITIAL_REGION = {
  latitude: START_COORD.latitude,
  longitude: START_COORD.longitude,
  latitudeDelta: START_DELTA,
  longitudeDelta: START_DELTA,
};

// Base resting position of the heat card / FAB, and how far they lift when
// NearbyDogsSheet is open — kept in sync with its own spring/timing so both
// move together instead of the sheet covering them.
const WIDGETS_BASE_BOTTOM = 165;
// Сколько домашняя зона остаётся на карте после нажатия «глаза».
const SHEET_HEIGHT_FALLBACK = 220; // real NearbyDogsSheet content is ~200-220px; used until onLayout measures it

// Chip (heatCard) left edge and its RESTING bottom (WIDGETS_BASE_BOTTOM — not
// the animated value). The attribution is measured from the real chip at runtime
// (measureHeatChip below); the fallback below (built in-component, since it needs
// the safe-area inset) is used only for the first frame, before measureInWindow
// reports.
const MAP_CHIP = { left: 16, bottom: WIDGETS_BASE_BOTTOM };
const HEAT_CHIP_HEIGHT = 54;

interface Props {
  navigation: any;
  onMenuPress?: () => void;
  drawerOpen?: boolean;
}

export function MapScreen({ navigation, onMenuPress, drawerOpen }: Props) {
  const insets = useSafeAreaInsets();
  const {
    t, lang, rtl, heatData, chipSeason, weatherIcon, isHeatLoading, setIsWalking, isGuest, isWalking,
    radius, setRadius, activeCategories, toggleCategory, userLocation, setUserLocation,
  } = useApp();
  const { ensureAccepted } = useTermsConsent();
  const { font } = useTypography();
  const styles = useMemo(() => makeStyles(font), [font]);

  const { markers, waterSources } = useMapMarkers();
  const { dogs: rawNearbyDogs, hiddenCount: nearbyHiddenCount, locationAvailable: nearbyLocationAvailable, refresh: refreshNearby } = useNearbyDogs(userLocation);
  const { blockedIds } = useBlocks();
  // Мгновенное скрытие заблокированных: сервер уберёт их со следующим опросом, но
  // до него фильтруем локально — так и карточки «рядом», и пины друзей исчезают
  // сразу после блокировки.
  const nearbyDogs = useMemo(
    () => rawNearbyDogs.filter((d) => !blockedIds.has(d.userId)),
    [rawNearbyDogs, blockedIds],
  );
  const nearbyTotal = nearbyDogs.length + nearbyHiddenCount;
  const { statusByUser: friendStatusByUser, refresh: refreshFriends } = useFriends();
  const [sendingFriendId, setSendingFriendId] = useState<string | null>(null);
  const [shareVisible, setShareVisible] = useState(false);

  // Walking friends we draw a pin for: accepted friends only, with a valid
  // position that isn't older than the hide cutoff. `everyone`-visibility
  // strangers stay in the sheet without a pin. Recomputed each 30s poll, so a
  // finished walk drops out (row gone) and a stale pin fades/disappears.
  const friendWalkers = useMemo(() => {
    const now = Date.now();
    return nearbyDogs
      .filter((d) => friendStatusByUser[d.userId] === 'friends')
      .map((d) => ({ ...d, ageMs: now - d.updatedAt }))
      .filter((d) => d.ageMs <= FRIEND_PIN_HIDE_MS && isValidCoord({ latitude: d.lat, longitude: d.lng }));
  }, [nearbyDogs, friendStatusByUser]);

  const [selectedFriendId, setSelectedFriendId] = useState<string | null>(null);
  // Selection resolves against the live list, so it self-clears when a friend's
  // walk ends or their pin goes stale.
  const selectedFriend = selectedFriendId
    ? friendWalkers.find((w) => w.userId === selectedFriendId) ?? null
    : null;

  async function handleAddNearbyFriend(userId: string) {
    if (sendingFriendId) return;
    setSendingFriendId(userId);
    const error = await sendFriendRequest(userId);
    if (error) console.warn('[MapScreen] send friend request error:', error);
    await refreshFriends();
    setSendingFriendId(null);
  }

  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [nearbySheetVisible, setNearbySheetVisible] = useState(false);
  const [bottomPanelHeight, setBottomPanelHeight] = useState(130);
  const [detailMarker, setDetailMarker] = useState<import('../lib/markerConfig').MapMarker | null>(null);
  const [locationCardVisible, setLocationCardVisible] = useState(false);
  const [privacySheetVisible, setPrivacySheetVisible] = useState(false);

  // Lift the heat card / FAB above NearbyDogsSheet while it's open, in sync
  // with its own open/close animation.
  const [nearbySheetHeight, setNearbySheetHeight] = useState(SHEET_HEIGHT_FALLBACK);
  // Android: нижняя панель = её содержимое + высота системной панели навигации
  // (у разных телефонов разная: кнопки ~48, жесты ~16–24), поэтому базу виджетов
  // считаем от неё, а не константой. 131 = WIDGETS_BASE_BOTTOM − 34 (нижняя
  // безопасная зона iPhone, под который подбиралась константа). На iOS — как было.
  // Первая Android-сборка с Mapbox (05.12.2026): с константой 165 логотип Mapbox
  // и кнопки наполовину уходили под панель.
  const widgetsBase = Platform.OS === 'android' ? 131 + insets.bottom : WIDGETS_BASE_BOTTOM;
  const widgetsBottom = useRef(new Animated.Value(widgetsBase)).current;
  const mapRef = useRef<MapView | null>(null);

  // Готовность карты = onMapReady произошёл И был onLayout с ненулевым размером.
  // Нужно state (не только ref), чтобы эффект firstFix перезапустился и выполнил
  // отложенное центрирование, когда карта наконец готова. Программное движение
  // камеры по неготовой карте улетает в «океан» (в релизе фикс приходит раньше
  // onMapReady/onLayout).
  const [mapReady, setMapReady] = useState(false);
  const mapReadyFiredRef = useRef(false);
  const mapLaidOutRef = useRef(false);
  function markMapReadyIfDone() {
    if (mapReadyFiredRef.current && mapLaidOutRef.current) setMapReady(true);
  }

  // ── Какая карта на экране: старая (Apple) или Mapbox (lib/mapEngine.ts) ──────
  // Mapbox-версия живёт в MapboxMainMap. Вся логика экрана (пузырь метки, «найти
  // меня», авто-центр на первом фиксе) общая: она ходит в карту через mapRef, а
  // под Mapbox в mapRef лежит тонкий переходник с теми же двумя методами, что
  // экран берёт у react-native-maps.
  const mapEngine = useMapEngine();
  const Mapbox = mapEngine === 'mapbox' ? getMapbox() : null;
  const mapboxHandleRef = useRef<MainMapHandle | null>(null);
  const handleMapboxReady = useCallback((handle: MainMapHandle) => {
    mapboxHandleRef.current = handle;
    mapRef.current = {
      pointForCoordinate: handle.pointFor,
      animateToRegion: (region: { latitude: number; longitude: number }, duration?: number) =>
        handle.centerOn(region, duration ?? 350),
    } as unknown as MapView;
    mapReadyFiredRef.current = true;
    mapLaidOutRef.current = true;
    setMapReady(true);
  }, []);
  // Карту переключили в DevPanel при открытом экране: новая ещё не готова —
  // программно двигать камеру нельзя, пока она сама не сообщит о готовности.
  const didMountEngineRef = useRef(false);
  useEffect(() => {
    if (!didMountEngineRef.current) {
      didMountEngineRef.current = true;
      return;
    }
    mapReadyFiredRef.current = false;
    mapLaidOutRef.current = false;
    mapboxHandleRef.current = null;
    setMapReady(false);
  }, [mapEngine]);

  // ── Домашняя зона на главной карте (только Mapbox) ──────────────────────────
  // Зона видна всегда (решение Влада 29.11.2026; до этого её показывала
  // кнопка-«глаз» на 6 секунд — кнопка убрана). Позже — мягкий «пульс».
  // Скриншот, на который попала зона, — предупреждаем, что на снимке виден дом
  // (сам снимок отменить нельзя). Зона за краем экрана — молчим.
  const [homeZone, setHomeZone] = useState<HomeZone | null>(null);
  // Зону могли настроить или убрать на экране настроек — перечитываем при
  // каждом возврате на карту.
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      loadHomeZone()
        .then((zone) => { if (!cancelled) setHomeZone(zone); })
        .catch(() => { if (!cancelled) setHomeZone(null); });
      return () => { cancelled = true; };
    }, [])
  );
  // Слушаем скриншоты ТОЛЬКО пока карта — открытый экран. Карта остаётся
  // смонтированной под Профилем, Настройками, прогулкой и т.д.; с обычным
  // useEffect предупреждение всплывало на любом экране, где зоны и не видно.
  useFocusEffect(
    useCallback(() => {
      if (!Mapbox || !homeZone) return;
      return onScreenshot(() => {
        const handle = mapboxHandleRef.current;
        // Не смогли узнать, в кадре ли зона, — считаем, что в кадре (осторожная сторона).
        const check = handle ? handle.isOnScreen(homeZone).catch(() => true) : Promise.resolve(true);
        check.then((onScreen) => {
          if (onScreen) Alert.alert(t('map.homeZone.screenshotTitle'), t('map.homeZone.screenshotBody'));
        });
      });
    }, [Mapbox, homeZone, t])
  );

  // Первый GPS-фикс за открытие экрана → один раз плавно центрируемся на
  // пользователе. didAutoCenter гасит повтор; userMovedMap отменяет авто-центр,
  // если человек успел подвигать карту жестом до прихода фикса — не дёргаем.
  const didAutoCenterRef = useRef(false);
  const userMovedMapRef = useRef(false);

  // Apple logo / Legal placement: measure the REAL chip (not a constant) so the
  // ornaments hug its top edge. measureInWindow gives screen-space top/left; we
  // only update state when the chip actually moved, so the native map isn't
  // re-inset on unrelated renders. The chip's onLayout fires at its RESTING
  // position (an ancestor move — the NearbyDogsSheet lift — doesn't retrigger a
  // child's onLayout), so the ornaments stay put while the chip animates up.
  const screenH = Dimensions.get('window').height;
  const heatChipRef = useRef<any>(null);
  // На карте Mapbox под чипом стоит строка с логотипом — чип выше на её высоту.
  // У Apple логотип над чипом, чип остаётся на своём месте.
  const chipBottom = useMemo(
    () => (Mapbox ? Animated.add(widgetsBottom, MAPBOX_LOGO_ROW) : widgetsBottom),
    [Mapbox, widgetsBottom],
  );
  const [mapAttribution, setMapAttribution] = useState<MapAttributionInsets>(() => ({
    // Fallback (first frame only): chip's resting top-from-bottom is
    // WIDGETS_BASE_BOTTOM + chip height; same DESIRED_GAP/margins as the function.
    top: 0, right: 0,
    bottom: widgetsBase + HEAT_CHIP_HEIGHT + 4 - 8 - insets.bottom,
    left: MAP_CHIP.left - 4,
  }));
  const measureHeatChip = useCallback(() => {
    heatChipRef.current?.measureInWindow((x: number, y: number, w: number, h: number) => {
      if (!w) return; // not laid out yet
      const fallback = {
        left: MAP_CHIP.left - 4,
        bottom: widgetsBase + HEAT_CHIP_HEIGHT + 4 - 8 - insets.bottom,
      };
      const next = mapAttributionInsets({ top: y, left: x }, screenH, insets.bottom, fallback);
      setMapAttribution((prev) => {
        if (prev.bottom === next.bottom && prev.left === next.left) return prev;
        const win = Dimensions.get('window');
        mapDebug.log(
          `PAD x=${x},y=${y},w=${w},h=${h} win=${win.width}×${win.height} → t${next.top} r${next.right} b${next.bottom} l${next.left}`,
        );
        return next;
      });
    });
  }, [screenH, insets.bottom]);
  // Screen position of the open marker's pin, so the callout can sit on it.
  // refresh() is wired to the map's region events below — the bubble has to
  // follow its pin while the map moves under it.
  const { point: calloutAnchor, refresh: refreshCalloutAnchor } = useCalloutAnchor(
    mapRef,
    detailMarker ? { latitude: detailMarker.lat, longitude: detailMarker.lng } : null
  );
  // Second anchor for the friend callout — same pin-tracking machinery.
  const { point: friendAnchor, refresh: refreshFriendAnchor } = useCalloutAnchor(
    mapRef,
    selectedFriend ? { latitude: selectedFriend.lat, longitude: selectedFriend.lng } : null
  );

  // Center the map on a friend's pin when their card is tapped in the sheet.
  function handleNearbyCardPress(userId: string) {
    const w = friendWalkers.find((x) => x.userId === userId);
    if (!w) return; // not a friend / no pin → do nothing
    setNearbySheetVisible(false);
    moveCamera('friendCard', { latitude: w.lat, longitude: w.lng });
  }

  function handleMapPress(e: MapPressEvent) {
    // Android delivers a marker tap through the map's onPress as well. That
    // gesture is what opened the callout — it must not close it again.
    if (e.nativeEvent.action === 'marker-press') return;
    setDetailMarker(null);
    setSelectedFriendId(null);
  }

  useEffect(() => {
    // Open: sit just above the sheet's top edge. Closed: rest at the base offset.
    const target = nearbySheetVisible ? nearbySheetHeight + 16 : widgetsBase;
    // 'bottom' is a layout prop — no native driver support, so both branches
    // animate on the JS thread (useNativeDriver: false).
    const animation = nearbySheetVisible
      ? Animated.spring(widgetsBottom, { toValue: target, useNativeDriver: false, tension: 65, friction: 11 })
      : Animated.timing(widgetsBottom, { toValue: target, duration: 250, easing: Easing.in(Easing.ease), useNativeDriver: false });
    animation.start();
  }, [nearbySheetVisible, nearbySheetHeight, widgetsBottom, widgetsBase]);

  // Live user position for the custom location marker. The marker slides to
  // each new fix instead of teleporting — see useSmoothedPosition.
  const { coord: userCoord, hasFix: hasUserFix, moveTo: moveUserMarker } = useSmoothedPosition();
  const [accuracy, setAccuracy] = useState<number | undefined>(undefined);

  // Subscriptions live in refs (not the effect closure) so a late start —
  // an in-app grant via handleEnableLocation — is still covered by the
  // unmount cleanup. Caller is responsible for permission being granted.
  const locationSubRef = useRef<Location.LocationSubscription | null>(null);
  const locationUnmountedRef = useRef(false);
  // Second gate, after accuracy: drops fixes that report a healthy accuracy
  // but land somewhere no walker could have reached. Holds the stream's
  // reference position, so it lives as long as the screen, not the watcher.
  const glitchFilter = useRef(createGlitchFilter<Location.LocationObjectCoords>()).current;

  // Compass: Animated.Value straight into the marker — a heading tick never
  // re-renders this screen. Enabled once location permission is confirmed
  // (same gate the old inline watcher had via startLocationWatcher), and
  // paused while a walk is active — WalkScreen owns the compass then.
  const [locationGranted, setLocationGranted] = useState(false);
  const { headingAnim, reportGpsFix } = useHeading(locationGranted && !isWalking);
  // Ref mirror of isWalking for the async gap in startLocationWatcher —
  // a walk that started while watchPositionAsync was in flight must not
  // leave a live duplicate subscription behind.
  const walkPausedRef = useRef(isWalking);

  async function startLocationWatcher() {
    setLocationGranted(true); // callers only invoke this with permission granted
    if (locationSubRef.current) return; // one watcher max
    const sub = await Location.watchPositionAsync(
      { accuracy: Location.Accuracy.BestForNavigation, timeInterval: 1000, distanceInterval: 2 },
      (loc) => {
        // A fix worse than the gate is dropped whole: it moves neither the
        // marker nor the position everything else (radius filter, nearby
        // dogs, heading source) reads from. What survives that goes through
        // the plausibility filter, which may hold a fix back for one tick
        // and then release it together with the fix that confirmed it.
        if (!isAccurateFix(loc.coords.accuracy)) return;
        for (const coords of glitchFilter.accept(loc.coords, loc.timestamp)) {
          const pt = { latitude: coords.latitude, longitude: coords.longitude };
          moveUserMarker(pt);
          setUserLocation(pt);
          setAccuracy(coords.accuracy ?? undefined);
          reportGpsFix(coords);
        }
      }
    );
    // While we awaited: a concurrent start may have won, the screen unmounted,
    // or a walk began (WalkScreen's watcher feeds the shared context now)
    if (locationUnmountedRef.current || locationSubRef.current || walkPausedRef.current) {
      sub.remove();
      return;
    }
    locationSubRef.current = sub;
  }

  // Walk starts → drop our GPS watcher (WalkScreen runs its own and writes
  // userLocation to the shared context). Walk ends → resume, provided
  // permission was ever granted.
  useEffect(() => {
    walkPausedRef.current = isWalking;
    if (isWalking) {
      locationSubRef.current?.remove();
      locationSubRef.current = null;
      // WalkScreen's watcher owns the position now; whatever we last saw is
      // no longer the previous fix of a continuous stream.
      glitchFilter.reset();
    } else if (locationGranted) {
      startLocationWatcher();
    }
  }, [isWalking, locationGranted]);

  useEffect(() => {
    (async () => {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') return;
      await startLocationWatcher();
    })();
    return () => {
      locationUnmountedRef.current = true;
      locationSubRef.current?.remove();
      locationSubRef.current = null;
    };
  }, []);

  // Первый валидный фикс → однократный плавный авто-центр. Нет разрешения /
  // фикса → userLocation остаётся null, эффект ничего не делает, остаёмся на
  // START_COORD (Бат-Ям). centerMapOn несёт свой isValidCoord-guard.
  useEffect(() => {
    if (didAutoCenterRef.current || userMovedMapRef.current) return;
    if (!isValidCoord(userLocation)) return;
    // Карта ещё не готова → откладываем: НЕ помечаем one-shot выполненным, чтобы
    // при переходе mapReady=true эффект перезапустился и центрировал по
    // последнему валидному userLocation.
    if (!mapReady) {
      mapDebug.log(`DEFER:firstFix ${userLocation!.latitude},${userLocation!.longitude}`);
      return;
    }
    didAutoCenterRef.current = true;
    mapDebug.log(`LOC ${userLocation!.latitude},${userLocation!.longitude},${accuracy ?? '?'}`);
    moveCamera('firstFix', userLocation);
  }, [userLocation, mapReady]);

  const hiddenCount = Object.values(activeCategories).filter((v) => !v).length;

  // Bell badge: pending incoming friend requests. Lightweight head-count on
  // focus — returning from NotificationsScreen refocuses Main, so the badge
  // updates right after accept/decline without any polling.
  const [pendingRequestCount, setPendingRequestCount] = useState(0);
  useFocusEffect(
    useCallback(() => {
      if (isGuest) {
        setPendingRequestCount(0);
        return;
      }
      let cancelled = false;
      (async () => {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user || cancelled) return;
        const { count } = await supabase
          .from('friendships')
          .select('id', { count: 'exact', head: true })
          .eq('addressee_id', user.id)
          .eq('status', 'pending');
        if (!cancelled) setPendingRequestCount(count ?? 0);
      })();
      return () => {
        cancelled = true;
      };
    }, [isGuest])
  );

  // Returning to the map (e.g. after accepting a friend elsewhere) pulls fresh
  // friends + nearby walks instead of waiting out the 30s poll. Skip the very
  // first focus — both hooks already load() on mount, so refetching here too
  // would be a redundant back-to-back request on startup.
  const didInitialFocus = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (!didInitialFocus.current) {
        didInitialFocus.current = true;
        return;
      }
      refreshFriends();
      refreshNearby();
    }, [refreshFriends, refreshNearby])
  );

  // Geolocation is fetched lazily — only once the user picks a radius other than "all"
  async function handleRadiusChange(next: RadiusFilter) {
    if (next !== 'all' && !userLocation) {
      const { granted } = await ensureLocationPermission();
      if (!granted) {
        setLocationCardVisible(true);
        return; // radius stays whatever it was — never silently claim "500m" while showing everything
      }
      const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      setUserLocation({ latitude: loc.coords.latitude, longitude: loc.coords.longitude });
    }
    setRadius(next);
  }

  // "Включить" in NearbyDogsSheet's no-location state. granted → start the
  // watcher immediately (the mount effect never retries after a denial), so
  // the sheet comes alive without leaving the screen. blocked → recovery card;
  // a bare first-time denial already got its own native dialog from this same
  // ensureLocationPermission() call.
  async function handleEnableLocation() {
    const { granted, blocked } = await ensureLocationPermission();
    if (granted) {
      startLocationWatcher();
      return;
    }
    if (blocked) setLocationCardVisible(true);
  }

  // Memoised so unrelated re-renders don't re-run the haversine filter over
  // every marker and water source.
  const { filteredMarkers, filteredWaterSources } = useMemo(
    () => filterMarkersAndWater(markers, waterSources, radius, activeCategories, userLocation),
    [markers, waterSources, radius, activeCategories, userLocation],
  );

  // Zoom gate: сильно отдалили → инфраструктуру (water/park/dog_park + точки
  // воды) НЕ монтируем вовсе — их ~1600, и на широком зуме они дают лаг 10-15 с
  // при панорамировании. Это перф-мера, а не фильтр категорий; опасные
  // пользовательские метки (hazard/danger/…) рисуются всегда. Ремоунт пинов
  // безопасен: «океан» был из-за нестабильной ссылки initialRegion (уже
  // исправлено), а не из-за пересборки аннотаций. Состояние — по гистерезису
  // из onRegionChangeComplete.
  const [infraHidden, setInfraHidden] = useState(false); // старт = городской зум, показываем
  // Android: вьюпорт-куллинг вместо монтирования всех ~1660 пинов сразу (ANR на
  // слабом устройстве). Регион — из onRegionChangeComplete; до первого известного
  // региона инфраструктуру не монтируем; потолок 150 пинов → инфраструктуру
  // скрываем (см. selectVisiblePins). iOS: androidPins === null → дерево прежнее.
  const [visibleRegion, setVisibleRegion] = useState<ViewportRegion | null>(null);
  const androidPins = useMemo(
    () => (Platform.OS === 'android'
      ? selectVisiblePins(visibleRegion, filteredMarkers, filteredWaterSources)
      : null),
    [visibleRegion, filteredMarkers, filteredWaterSources],
  );
  const markersToRender = useMemo(() => {
    if (androidPins) {
      const list = androidPins.markers;
      // Метка с открытым callout не размонтируется, пока callout открыт, даже
      // если пан увёл её за пределы вьюпорта (иначе повиснет пустой callout).
      if (detailMarker && !list.some((m) => m.id === detailMarker.id)) return [...list, detailMarker];
      return list;
    }
    return infraHidden ? filteredMarkers.filter((m) => !INFRA_MARKER_TYPES.includes(m.type)) : filteredMarkers;
  }, [androidPins, detailMarker, filteredMarkers, infraHidden]);
  const waterToRender = androidPins ? androidPins.waterSources : (infraHidden ? [] : filteredWaterSources);

  async function handleStartWalk() {
    // Выбор видимости — ОДИН раз, ДО системного запроса геолокации (не
    // одновременно) и только залогиненному (гостям не показываем). Пока ключа
    // нет — открываем шторку и ждём выбора; старт продолжит handlePrivacyChoose.
    if (!isGuest) {
      // Страховка Apple 1.2: прогулку видят другие — сначала согласие с условиями.
      if (!(await ensureAccepted())) return;
      const stored = await AsyncStorage.getItem('privacy_visibility');
      if (!stored) {
        setPrivacySheetVisible(true);
        return;
      }
    }
    await proceedStartWalk();
  }

  // Выбор во шторке: сохраняем и сразу продолжаем старт, без лишних нажатий.
  async function handlePrivacyChoose(v: Visibility) {
    await AsyncStorage.setItem('privacy_visibility', v);
    setPrivacySheetVisible(false);
    await proceedStartWalk();
  }

  async function proceedStartWalk() {
    // Location gate strictly before the heat intercept — without it the
    // walk can start but never actually get tracked/saved (WalkScreen's
    // GPS watcher silently no-ops without permission).
    const { granted } = await ensureLocationPermission();
    if (!granted) {
      setLocationCardVisible(true);
      return;
    }

    if (heatData.status === 'danger') {
      logEvent('heat_warning_shown');
      navigation.navigate('HeatWarning');
    } else {
      logEvent('walk_started', { heat: isHeatLoading ? 'unknown' : heatData.status, after_warning: false });
      setIsWalking(true);
      navigation.navigate('WalkActive');
    }
  }

  // Единственная точка программного движения камеры. source — короткая метка
  // места вызова (firstFix / locateBtn / …) для диагностического лога. Поведение
  // не изменилось: тот же isValidCoord-guard и тот же animateToRegion; лог —
  // no-op без EXPO_PUBLIC_MAP_DEBUG.
  function moveCamera(source: string, target: { latitude: number; longitude: number }) {
    // Карта не готова (нет onMapReady/onLayout) → не двигаем: animateToRegion по
    // неготовой карте улетает в океан. Для firstFix сработает отложенный путь в
    // эффекте выше (DEFER); для locateBtn тап просто игнорируется.
    if (!mapReady) {
      mapDebug.log(`SKIP:${source}`);
      return;
    }
    // ~city-block zoom
    const region = { ...target, latitudeDelta: 0.005, longitudeDelta: 0.005 };
    // Битая координата (NaN/undefined/0,0) увезла бы камеру в океан.
    if (!isValidCoord(target)) {
      mapDebug.log(`REJECT:${source} ${region.latitude},${region.longitude}`);
      return;
    }
    mapDebug.log(`ANIM:${source} → ${region.latitude},${region.longitude},${region.latitudeDelta}`);
    mapRef.current?.animateToRegion(region, 350);
  }

  // One-shot centre on the user — no follow mode. Without a position yet:
  // same permission flow as the other entry points (first-time denial already
  // got its native dialog; blocked → recovery card).
  async function handleCenterOnMe() {
    if (userLocation) {
      moveCamera('locateBtn', userLocation);
      return;
    }
    const { granted, blocked } = await ensureLocationPermission();
    if (!granted) {
      if (blocked) setLocationCardVisible(true);
      return;
    }
    startLocationWatcher();
    const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    const pt = { latitude: loc.coords.latitude, longitude: loc.coords.longitude };
    setUserLocation(pt);
    mapDebug.log(`LOC ${pt.latitude},${pt.longitude},${loc.coords.accuracy ?? '?'}`);
    moveCamera('locateBtn', pt);
  }

  function handleMenuPress() {
    setDetailMarker(null); // the popup floats above the map — don't let it hang over the drawer
    setSelectedFriendId(null);
    onMenuPress?.();
  }

  function handleBellPress() {
    setDetailMarker(null);
    setSelectedFriendId(null);
    navigation.navigate('Alerts');
  }

  const heatVis_ = heatVis[heatData.status];

  return (
    <View style={styles.container}>

      {/* ── Карта — занимает весь экран ── */}
      {Mapbox ? (
        <MapboxMainMap
          Mapbox={Mapbox}
          lang={lang}
          startCenter={START_COORD}
          markers={filteredMarkers}
          waterSources={filteredWaterSources}
          friends={friendWalkers}
          // AnimatedRegion: в рантайме у него есть Animated-значения latitude/longitude,
          // в типах react-native-maps они не объявлены.
          userCoord={userCoord as unknown as AnimatedCoord}
          hasUserFix={hasUserFix}
          homeZone={homeZone}
          homeZoneVisible={homeZone != null}
          waterLabel={(amenity) =>
            t(amenity === 'drinking_water' ? 'water.amenity.drinking_water' : 'water.amenity.default')
          }
          headingAnim={headingAnim}
          accuracy={accuracy}
          // Логотип Mapbox и «i» — вплотную к нижней панели, на прежнем месте
          // чипа; сам чип поднят над ними на MAPBOX_LOGO_ROW. Mapbox отсчитывает
          // отступ от безопасной зоны, а чип — от края экрана, поэтому вычитаем
          // insets.bottom.
          // iOS: Mapbox сам прибавляет нижнюю безопасную зону к отступу логотипа,
          // поэтому её вычитаем. Android: отступ считается от края вида карты
          // (карта под системной панелью навигации) — вычитать нечего, иначе
          // логотип уезжает под нижнюю панель (первая Android-сборка, 05.12.2026).
          ornamentBottom={Platform.OS === 'android' ? widgetsBase : WIDGETS_BASE_BOTTOM - insets.bottom}
          ornamentLeft={MAP_CHIP.left}
          // Низ карты закрыт панелью — «центр на мне» ставит точку в середину видимой
          // части (у Apple это делал mapPadding). Константа, не замер.
          bottomInset={widgetsBase}
          onReady={handleMapboxReady}
          onMarkerPress={(m) => { setSelectedFriendId(null); setDetailMarker(m); }}
          onFriendPress={(userId) => { setDetailMarker(null); setSelectedFriendId(userId); }}
          onMapPress={() => { setDetailMarker(null); setSelectedFriendId(null); }}
          onCameraMove={(byGesture) => {
            // Ручной жест до первого фикса отменяет авто-центр.
            if (byGesture) userMovedMapRef.current = true;
            refreshCalloutAnchor();
            refreshFriendAnchor();
          }}
          onCameraIdle={() => {
            refreshCalloutAnchor();
            refreshFriendAnchor();
          }}
        />
      ) : !OLD_MAP_ALLOWED ? (
      <MapUnavailable />
      ) : (
      <MapView
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        provider={PROVIDER_DEFAULT}
        initialRegion={INITIAL_REGION}
        cameraZoomRange={MAP_CAMERA_ZOOM_RANGE}
        showsMyLocationButton={false}
        showsCompass={false}
        toolbarEnabled={false}
        // Apple logo + Legal: positioned by MapKit via layoutMargins (mapPadding)
        // alone — one line directly above the asphalt chip, left-aligned and
        // hugging it (see mapAttributionInsets). Also lifts the logo clear of the
        // bottom panel, which otherwise covers it.
        // legalLabelInsets is intentionally not set (parity with WalkScreen): it
        // fights MapKit's layoutMargins placement inside layoutSubviews and
        // flickers under a moving camera. mapPadding shifts the visual centre up.
        mapPadding={mapAttribution}
        onMapReady={() => {
          mapReadyFiredRef.current = true;
          markMapReadyIfDone();
          mapDebug.log('READY');
          mapDebug.log('ZOOMRANGE on'); // видно на скриншоте, что билд с фиксом
        }}
        onLayout={(e) => {
          const { width, height } = e.nativeEvent.layout;
          if (width > 0 && height > 0) mapLaidOutRef.current = true;
          markMapReadyIfDone();
          mapDebug.log(`LAYOUT ${Math.round(width)}×${Math.round(height)}`);
        }}
        onPress={handleMapPress}
        // During the gesture the anchor is recomputed as fast as the bridge
        // keeps up; the Complete event guarantees a final exact placement.
        onRegionChange={(_region, details) => {
          // Ручной жест до первого фикса отменяет авто-центр (программные
          // движения камеры приходят с isGesture=false и его не взводят).
          if ((details as any)?.isGesture) userMovedMapRef.current = true;
          refreshCalloutAnchor();
          refreshFriendAnchor();
        }}
        onRegionChangeComplete={(region, details) => {
          if (mapDebug.enabled) {
            mapDebug.log(
              `RC ${region?.latitude},${region?.longitude},${region?.latitudeDelta},${region?.longitudeDelta},gesture=${(details as any)?.isGesture}`,
            );
          }
          // Android: вьюпорт-куллинг по региону; iOS: прежний зум-гейт infra.
          if (Platform.OS === 'android') {
            if (region) setVisibleRegion(region);
          } else {
            setInfraHidden((prev) => nextInfraHidden(prev, region?.latitudeDelta));
          }
          refreshCalloutAnchor();
          refreshFriendAnchor();
        }}
      >
        {/* Своя метка позиции. Всегда смонтирована под стабильным key="me":
            переключение типов в фильтре не должно размонтировать/пересоздать
            узел — этот churn и ронял стрелку (симптом a). До первого фикса
            userCoord = 0,0, метку не размонтируем, а прячем (iOS — opacity 0,
            Android — visible=false внутри компонента). Ветвление по платформе:
            на Android рисуем отдельными оверлеями карты (Fabric режет SVG-детей
            одного маркера), на iOS — прежнее дерево из main. */}
        {Platform.OS === 'android' ? (
          <UserLocationMarkerAndroid
            key="me"
            coordinate={userCoord}
            center={userLocation}
            headingAnim={headingAnim}
            accuracy={accuracy}
            visible={hasUserFix}
          />
        ) : (
          <MarkerAnimated
            key="me"
            coordinate={userCoord}
            opacity={hasUserFix ? 1 : 0}
            anchor={{ x: 0.5, y: 0.5 }}
            flat
            // Above every other marker (friend pins are 2, hazards/water 1).
            zIndex={3}
            // Constant true on this one marker only: the native-driven rotation
            // needs a live view. The rest of the map never pulses anymore.
            tracksViewChanges
          >
            <UserLocationMarker headingAnim={headingAnim} accuracy={accuracy} />
          </MarkerAnimated>
        )}

        {markersToRender.map((m) => (
          <MapMarkerIcon
            key={m.id}
            coordinate={{ latitude: m.lat, longitude: m.lng }}
            type={m.type}
            emoji={MARKER_CONFIG[m.type]?.emoji ?? '📍'}
            color={MARKER_CONFIG[m.type]?.pinColor ?? '#6b7280'}
            onPress={() => { setSelectedFriendId(null); setDetailMarker(m); }}
          />
        ))}

        {waterToRender.map((w) => (
          <MapMarkerIcon
            key={`water-${w.id}`}
            coordinate={{ latitude: w.lat, longitude: w.lng }}
            type="water"
            emoji={MARKER_CONFIG.water.emoji}
            color={MARKER_CONFIG.water.pinColor}
            title={MARKER_CONFIG.water.emoji}
            description={t(w.amenity === 'drinking_water' ? 'water.amenity.drinking_water' : 'water.amenity.default')}
          />
        ))}

        {friendWalkers.map((w) => (
          <FriendWalkerMarker
            key={`friend-${w.userId}`}
            coordinate={{ latitude: w.lat, longitude: w.lng }}
            avatar={w.avatar}
            ageMs={w.ageMs}
            onPress={() => { setDetailMarker(null); setSelectedFriendId(w.userId); }}
          />
        ))}
      </MapView>
      )}

      {/* ── Hamburger — top-left ── */}
      {!drawerOpen && (
        <TouchableOpacity
          onPress={handleMenuPress}
          accessibilityRole="button"
          accessibilityLabel={t('a11y.menu')}
          hitSlop={{ top: 4, right: 4, bottom: 4, left: 4 }}
          style={[styles.iconBtn, shadows.sm, { position: 'absolute', zIndex: 30, top: insets.top + 8, left: 14 }]}
          activeOpacity={0.8}
        >
          <Menu size={20} color={colors.ink} />
        </TouchableOpacity>
      )}

      {/* ── Filter — top-right group ── */}
      <TouchableOpacity
        onPress={() => { setDetailMarker(null); setSelectedFriendId(null); setFilterSheetOpen(true); }}
        style={[styles.iconBtn, shadows.sm, { position: 'absolute', zIndex: 30, top: insets.top + 8, right: 66 }]}
        activeOpacity={0.8}
      >
        <SlidersHorizontal size={20} color={colors.ink} />
        {hiddenCount > 0 && (
          <View style={styles.filterBadge}>
            <Text style={styles.filterBadgeTxt}>{hiddenCount}</Text>
          </View>
        )}
      </TouchableOpacity>

      {/* ── Bell — top-right ── */}
      <TouchableOpacity
        onPress={handleBellPress}
        style={[styles.iconBtn, shadows.sm, { position: 'absolute', zIndex: 30, top: insets.top + 8, right: 14 }]}
        activeOpacity={0.8}
      >
        <Bell size={20} color={colors.ink} />
        {pendingRequestCount > 0 && (
          <View style={styles.filterBadge}>
            <Text style={styles.filterBadgeTxt}>
              {pendingRequestCount > 9 ? '9+' : pendingRequestCount}
            </Text>
          </View>
        )}
      </TouchableOpacity>

      {/* ── Heat card — always rendered; plate keeps a constant height across
             loading / no-data / data states ── */}
      <Animated.View style={{ position: 'absolute', zIndex: 50, bottom: chipBottom, left: MAP_CHIP.left }}>
        <TouchableOpacity
          ref={heatChipRef}
          onLayout={measureHeatChip}
          style={[styles.heatCard, shadows.sm]}
          onPress={() => navigation.navigate('PavementTemp')}
          activeOpacity={0.8}
          accessibilityLabel={heatChipA11yLabel(isHeatLoading, chipSeason, heatData, weatherIcon, t)}
        >
          <HeatChip
            isLoading={isHeatLoading}
            season={chipSeason}
            heatData={heatData}
            weatherIcon={weatherIcon}
            summerColor={heatVis_.color}
            t={t}
          />
        </TouchableOpacity>
      </Animated.View>

      {/* ── Right-hand map controls column: locate-me above add-marker FAB.
             Physical right — deliberately not mirrored in RTL, same as the FAB. ── */}
      <Animated.View style={{ position: 'absolute', zIndex: 50, bottom: widgetsBottom, right: 16, gap: 12 }}>
        <LocateButton onPress={handleCenterOnMe} />
        <TouchableOpacity
          style={[styles.mapControlBtn, shadows.lg]}
          accessibilityRole="button"
          accessibilityLabel={t('a11y.addMarker')}
          onPress={() => {
            if (isGuest) {
              navigation.navigate('RegisterPrompt');
            } else {
              // Метку может поставить любой вошедший пользователь, с прогулкой
              // или без (решение 25.11.2026: меток мало, а от спама защищает
              // серверный лимит в markers_guard_insert). Статус «Надёжный»
              // остался только как звание в профиле.
              navigation.navigate('MarkerCreate');
            }
          }}
          activeOpacity={0.85}
        >
          <MapPinPlusInside size={24} color={colors.white} />
        </TouchableOpacity>
      </Animated.View>

      {/* ── Coverage banner — показывается, если пользователь вне зоны покрытия ── */}
      <CoverageBanner />

      {/* ── NearbyDogsSheet — абсолютный, bottomOffset = высота нижней панели ── */}
      {/* box-none: обёртка сама тачи не перехватывает — только контент шторки.
          Закрытая шторка уехала translateY:300 за экран (хит-область там же),
          поэтому низ карты снова кликается. Без этого невидимая обёртка
          (bottom:0, высотой во весь контент шторки) блокировала ~половину экрана. */}
      <View style={styles.nearbySheetWrap} pointerEvents={drawerOpen ? 'none' : 'box-none'}>
        <NearbyDogsSheet
          visible={nearbySheetVisible}
          onClose={() => setNearbySheetVisible(false)}
          bottomOffset={bottomPanelHeight}
          onHeightChange={setNearbySheetHeight}
          dogs={nearbyDogs}
          anonymousCount={nearbyHiddenCount}
          locationAvailable={nearbyLocationAvailable}
          onEnableLocation={handleEnableLocation}
          statusByUser={friendStatusByUser}
          onAddFriend={handleAddNearbyFriend}
          sendingUserId={sendingFriendId}
          onCardPress={handleNearbyCardPress}
          onInvite={() => setShareVisible(true)}
        />
      </View>

      {/* ── Нижняя панель — абсолютная, всегда внизу ── */}
      {/* Пока меню открыто — не принимаем касания: свайп слайдера не должен
          случайно начать прогулку (видимо меню и так перекрывает панель). */}
      <View
        style={[styles.bottomPanel, { paddingBottom: insets.bottom + 12 }]}
        pointerEvents={drawerOpen ? 'none' : 'auto'}
        onLayout={e => setBottomPanelHeight(e.nativeEvent.layout.height)}
      >
        <TouchableOpacity onPress={() => { setDetailMarker(null); setSelectedFriendId(null); setNearbySheetVisible(true); }} activeOpacity={0.7}>
          <View style={styles.walkersRow}>
            <Text style={styles.walkersEmoji}>🐕🐕🦮</Text>
            <Text style={styles.walkersTxt}>{nearbyTotal}  {t('map.walkingNearby')}</Text>
          </View>
        </TouchableOpacity>

        {/* С какой собакой иду — только у кого их больше одной */}
        {!isGuest && <WalkDogChip />}

        <WalkSlider
          asphaltTemp={heatData.surface_est_c}
          onWalkStart={handleStartWalk}
          onSwipeStart={() => { setDetailMarker(null); setSelectedFriendId(null); }}
        />
      </View>

      <MarkerFilterSheet
        visible={filterSheetOpen}
        onClose={() => setFilterSheetOpen(false)}
        radius={radius}
        onRadiusChange={handleRadiusChange}
        activeCategories={activeCategories}
        onToggleCategory={toggleCategory}
        markerConfig={MARKER_CONFIG}
        t={t}
      />

      <MarkerCallout
        marker={detailMarker}
        anchor={calloutAnchor}
        onClose={() => setDetailMarker(null)}
      />

      <FriendCallout
        friend={selectedFriend
          ? { dogName: selectedFriend.dogName, ownerName: selectedFriend.ownerName, updatedAt: selectedFriend.updatedAt }
          : null}
        anchor={friendAnchor}
        topInset={insets.top}
        t={t}
        rtl={rtl}
        onClose={() => setSelectedFriendId(null)}
      />

      {locationCardVisible && (
        <LocationRequiredCard onDismiss={() => setLocationCardVisible(false)} />
      )}

      {!isGuest && <ShareProfileSheet visible={shareVisible} onClose={() => setShareVisible(false)} />}

      {/* Выбор видимости перед первой прогулкой (только залогиненным, пока нет
          privacy_visibility). Закрытие по фону = прогулка не стартует. */}
      {!isGuest && (
        <PrivacyChoiceSheet
          visible={privacySheetVisible}
          onChoose={handlePrivacyChoose}
          onClose={() => setPrivacySheetVisible(false)}
        />
      )}

      {/* Диагностический оверлей камеры/данных — только при EXPO_PUBLIC_MAP_DEBUG=1
          (preview). Без флага возвращает null и ничего не пишет. */}
      <MapDebugOverlay />

    </View>
  );
}

const makeStyles = (font: Record<FontRole, string>) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surface },

  // Top
  row: { flexDirection: 'row', alignItems: 'center' },
  iconBtn: {
    width: 44,
    height: 44,
    borderRadius: radii.sm,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    backgroundColor: '#9b1c1c',
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterBadgeTxt: {
    fontSize: 11,
    fontFamily: font.heading,
    color: colors.white,
  },

  // Heat card — bottom-left, rectangular. Fixed height so the plate doesn't
  // change size between loading ("—°") / no-data / data states. Содержимое
  // (лето/зима/загрузка) рендерит общий HeatChip.
  heatCard: {
    backgroundColor: colors.card,
    borderRadius: radii.sm,
    paddingHorizontal: 12,
    height: 54,
    justifyContent: 'center',
    minWidth: 64,
  },

  // Shared look of the right-hand map controls (locate-me + add-marker FAB)
  mapControlBtn: {
    width: 52,
    height: 52,
    borderRadius: radii.sm,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // «Глаз» нажат (зона видна): инверсия — белая кнопка с зелёным значком.
  mapControlBtnActive: {
    backgroundColor: colors.white,
  },
  fabIcon: {
    fontSize: 28,
    color: colors.white,
    lineHeight: 32,
    marginTop: -2,
  },

  nearbySheetWrap: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 10,
  },

  // Bottom panel — абсолютный, всегда внизу
  bottomPanel: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 20,
    backgroundColor: colors.card,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    paddingTop: 16,
    paddingHorizontal: 16,
    gap: 12,
  },
  walkersRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  walkersEmoji: {
    fontSize: 18,
  },
  walkersTxt: {
    fontSize: 15,
    fontFamily: font.bodyBold,
    color: colors.ink,
  },

});
