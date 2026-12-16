import React, { createContext, useContext, useState, useEffect, useCallback, useRef, ReactNode } from 'react';
import { I18nManager } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Lang, t as translate, isRTL, loadSavedLang, saveLang } from '../i18n';
import { supabase } from '../lib/supabase';
import { LatLng } from '../lib/geo';
import { RadiusFilter } from '../components/MarkerFilterSheet';
import { useAsphaltTemp, HeatStatus, HourlyPoint } from './useAsphaltTemp';
import { useChipSeason } from './useChipSeason';
import { ChipSeason } from '../lib/heat';
import { checkAndAwardBadges } from '../lib/badges';
import { flushPendingWalkHistory, WalkPathPoint } from '../lib/walkHistory';
import { loadAutoFinished, clearAutoFinished, finalizeAutoFinished, isValidWalk } from '../lib/walkFinalize';
import { loadLiveWalk, clearLiveWalk, liveWalkDurationS } from '../lib/walkLiveSnapshot';
import { closeParkCheckin } from '../lib/parkCheckin';
import type { AutoFinishReason } from '../lib/autoFinish';
import { emitDevSettingsChange } from '../constants/dev';
import { syncBirthdayNotifications } from '../lib/birthdayNotif';
import { syncPushToken } from '../lib/pushToken';

export interface HeatData {
  status: HeatStatus;
  surface_est_c: number;
  air_temp_c: number;
  // false when the weather source returned nothing (surfaceTempC null) — lets
  // the chip show "no data" instead of a misleading 0°.
  has_data: boolean;
}

export interface AbandonedWalk {
  distanceKm: number;
  startedAt: string;
  updatedAt: string;
  // Есть только у прогулки, восстановленной из живого снимка на телефоне
  // (lib/walkLiveSnapshot): маршрут, шаги и собака. У восстановленной по строке
  // active_walks их нет — сервер их не хранит.
  steps?: number | null;
  path?: WalkPathPoint[] | null;
  dogResolved?: boolean;
  dogId?: string | null;
}

// A walk auto-finished (lib/autoFinish) while the app was in the background
// and then evicted — saved on this cold start, shown by WalkRecoveryModal.
export interface AutoFinishedNotice {
  reason: AutoFinishReason;
  endedAt: string;
  distanceKm: number;
  durationS: number;
  isValidWalk: boolean;
}

export interface AppState {
  lang: Lang;
  rtl: boolean;
  setLang: (lang: Lang) => void;
  t: (key: string, vars?: Record<string, string | number>) => string;
  heatData: HeatData;
  // Режим чипа температуры: 'summer' = асфальт+опасность, 'winter' = погода сейчас.
  chipSeason: ChipSeason;
  isHeatLoading: boolean;
  isWalking: boolean;
  setIsWalking: (v: boolean) => void;
  isGuest: boolean;
  setIsGuest: (v: boolean) => void;
  isTrusted: boolean;
  confirmedCount: number;
  refreshTrustStatus: () => void;
  radius: RadiusFilter;
  setRadius: (r: RadiusFilter) => void;
  activeCategories: Record<string, boolean>;
  toggleCategory: (key: string) => void;
  userLocation: LatLng | null;
  setUserLocation: (loc: LatLng) => void;
  abandonedWalk: AbandonedWalk | null;
  clearAbandonedWalk: () => void;
  autoFinishedWalk: AutoFinishedNotice | null;
  clearAutoFinishedWalk: () => void;
  feelsLikeC: number | null;
  weatherDescription: string | null;
  weatherIcon: string | null;
  hourlyForecast: HourlyPoint[];
  sunsetEpoch: number | null;
  isFallbackLocation: boolean;
  // Диагностика dev-оверрайда температуры (читает только DevPanel).
  heatOverrideActive: boolean;
  realSurfaceTempC: number | null;
}

const DEFAULT_CATEGORIES: Record<string, boolean> = {
  park: true, dog_park: true, water: true, danger: true, hazard: true, aggressive_dog: true, forbidden: true,
  food: true, glass: true, jackal: true,
};

// Marker filter (radius + per-category toggles) is persisted so it survives a
// cold start — before this it lived only in memory, so any relaunch (iOS
// evicting the app from background, an OTA update applying on next launch, a
// crash) silently reset every toggle back to "everything on". Bump the suffix
// if the stored shape changes.
const MARKER_FILTER_KEY = 'marker_filter_v1';

const AppContext = createContext<AppState | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>('he');
  const [isWalking, setIsWalking] = useState(false);
  const [isGuest, setIsGuest]     = useState(true);
  const [isTrusted, setIsTrusted]         = useState(false);
  const [confirmedCount, setConfirmedCount] = useState(0);
  const currentUserId = useRef<string | null>(null);

  async function fetchTrustStatus(userId: string) {
    const { data } = await supabase.rpc('get_trust_status', { p_user_id: userId });
    if (data?.[0]) {
      setIsTrusted(data[0].is_trusted);
      setConfirmedCount(data[0].confirmed_count);
      // Marker-count badges (marker_1/3/5/10/25) can only change here —
      // confirmed_count is the only place this app learns a marker got
      // confirmed by someone else. Fire-and-forget: no UI to show a new
      // badge from this trigger, ProfileScreen just reflects it next open.
      checkAndAwardBadges(data[0].confirmed_count);
    }
  }

  function refreshTrustStatus() {
    if (currentUserId.current) fetchTrustStatus(currentUserId.current);
  }

  // ── Forgotten-walk recovery ──────────────────────────────────────────────
  // Checked once per app session, right after a session becomes available.
  // Any leftover active_walks row (stale or fresh — full walk resume isn't
  // implemented, see WalkRecoveryModal) surfaces the recovery card.
  const [abandonedWalk, setAbandonedWalk] = useState<AbandonedWalk | null>(null);
  const hasCheckedAbandonedWalk = useRef(false);
  // Walks that failed to insert on finish (see saveWalkHistory) are delivered
  // once per app session, as soon as an authenticated session is available.
  const hasFlushedPendingWalks = useRef(false);

  function flushPendingWalksOnce() {
    if (hasFlushedPendingWalks.current) return;
    hasFlushedPendingWalks.current = true;
    flushPendingWalkHistory();
  }

  const [autoFinishedWalk, setAutoFinishedWalk] = useState<AutoFinishedNotice | null>(null);

  async function checkAbandonedWalk(userId: string) {
    if (hasCheckedAbandonedWalk.current) return;
    hasCheckedAbandonedWalk.current = true;
    // An auto-finished snapshot wins over a leftover active_walks row: it is
    // the same walk, already cut at T, with its real path and steps.
    if (await finalizeAutoFinishedOnStart(userId)) {
      await clearLiveWalk(); // та же прогулка, уже сохранена автозавершением
      return;
    }
    // Живой снимок с телефона — главный источник: он есть и тогда, когда строки
    // active_walks нет (домашняя зона, видимость «никто»), и несёт маршрут с шагами.
    const live = await loadLiveWalk();
    if (live) {
      if (live.userId === userId && isValidWalk(live.distanceKm, liveWalkDurationS(live))) {
        setAbandonedWalk({
          distanceKm: live.distanceKm,
          startedAt: live.startedAt,
          updatedAt: live.updatedAt,
          steps: live.steps,
          path: live.path,
          dogResolved: live.dogResolved,
          dogId: live.dogId,
        });
        return;
      }
      // Чужой аккаунт или прогулка слишком короткая, чтобы засчитаться, —
      // сохранять нечего. Дальше — прежняя проверка строки active_walks (её всё
      // равно надо показать и снять, если осталась).
      await clearLiveWalk();
    }
    const { data } = await supabase
      .from('active_walks')
      .select('distance_km, started_at, updated_at')
      .eq('user_id', userId)
      .maybeSingle();
    if (data) {
      setAbandonedWalk({
        distanceKm: data.distance_km ?? 0,
        startedAt: data.started_at,
        updatedAt: data.updated_at,
      });
    }
  }

  function clearAbandonedWalk() {
    setAbandonedWalk(null);
  }

  // true → there was this user's snapshot and it has been handled.
  async function finalizeAutoFinishedOnStart(userId: string): Promise<boolean> {
    const walk = await loadAutoFinished();
    if (!walk) return false;
    if (walk.userId !== userId) {
      // Guest walk or another account's — nothing to attach it to.
      await clearAutoFinished();
      return false;
    }
    // confirmedCount state isn't loaded yet this early; badges only need it
    // for marker badges, which fetchTrustStatus re-checks on its own.
    const result = await finalizeAutoFinished(walk, 0);
    await supabase.from('active_walks').delete().eq('user_id', userId);
    closeParkCheckin('walk_end'); // a park check-in left open by that walk
    if (result) {
      setAutoFinishedWalk({
        reason: walk.reason,
        endedAt: walk.endedAt,
        distanceKm: walk.distanceKm,
        durationS: walk.durationS,
        isValidWalk: result.isValidWalk,
      });
    }
    return true;
  }

  function clearAutoFinishedWalk() {
    setAutoFinishedWalk(null);
  }

  // ── Live asphalt temperature (real OpenWeatherMap data, see useAsphaltTemp) ─
  const {
    surfaceTempC, airTempC, status: heatStatus, loading: isHeatLoading,
    feelsLikeC, weatherDescription, weatherIcon, hourlyForecast, sunsetEpoch, isFallbackLocation,
    overrideActive: heatOverrideActive, realSurfaceTempC,
  } = useAsphaltTemp(lang);
  const heatData: HeatData = {
    status: heatStatus,
    surface_est_c: surfaceTempC ?? 0,
    air_temp_c: airTempC ?? 0,
    has_data: surfaceTempC != null,
  };
  // Зима/лето для чипа температуры: по максимуму асфальта за 24 ч с гистерезисом
  // (+ dev-оверрайд внутри хука). Кормим эффективной температурой — той же, что
  // видит остальной UI (с учётом dev-оверрайда асфальта).
  const chipSeason = useChipSeason(surfaceTempC, hourlyForecast);

  // ── Marker filter (shared between MapScreen and WalkScreen) ────────────────
  const [radius, setRadius] = useState<RadiusFilter>('all');
  const [activeCategories, setActiveCategories] = useState<Record<string, boolean>>(DEFAULT_CATEGORIES);
  const [userLocation, setUserLocation] = useState<LatLng | null>(null);

  const toggleCategory = useCallback((key: string) => {
    setActiveCategories((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  // ── Persist the marker filter across cold starts ──────────────────────────
  // Gate writes on hydration: the first render holds the in-memory defaults, so
  // persisting before the restore completes would clobber the saved value with
  // "everything on". Once hydrated, every change is written back.
  const filterHydrated = useRef(false);

  useEffect(() => {
    AsyncStorage.getItem(MARKER_FILTER_KEY)
      .then((raw) => {
        if (raw) {
          const saved = JSON.parse(raw);
          if (saved?.radius) setRadius(saved.radius);
          if (saved?.activeCategories && typeof saved.activeCategories === 'object') {
            // Merge over the defaults: a marker type added in a later release is
            // absent from an old saved blob and must default to visible, not
            // vanish for anyone who saved a filter before it existed.
            setActiveCategories({ ...DEFAULT_CATEGORIES, ...saved.activeCategories });
          }
        }
      })
      .catch(() => {
        // Corrupt JSON or a read error → keep the in-memory defaults silently.
      })
      .finally(() => {
        filterHydrated.current = true;
      });
  }, []);

  useEffect(() => {
    if (!filterHydrated.current) return;
    AsyncStorage.setItem(
      MARKER_FILTER_KEY,
      JSON.stringify({ radius, activeCategories }),
    ).catch(() => {
      // Best-effort persistence; a failed write just means the next cold start
      // falls back to defaults, same as before this existed.
    });
  }, [radius, activeCategories]);

  useEffect(() => {
    loadSavedLang().then((savedLang) => {
      setLangState(savedLang);
    });
  }, []);

  // ── Sync isGuest with Supabase session ────────────────────────────────────
  // Runs once on mount (getSession) and then reactively on every auth change.
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setIsGuest(!session?.user);
      // A guest's auto-finished walk can't be saved anywhere — drop it.
      if (!session?.user) clearAutoFinished();
      // Dev-геттеры гейтятся по isDevUser и читаются один раз при монтировании
      // AppProvider — то есть до того, как сессия восстановлена. Без этого
      // пинка оверрайд оставался выключенным до следующего открытия DevPanel.
      emitDevSettingsChange();
      if (session?.user) {
        currentUserId.current = session.user.id;
        fetchTrustStatus(session.user.id);
        checkAbandonedWalk(session.user.id);
        flushPendingWalksOnce();
      }
    });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setIsGuest(!session?.user);
      // Логин/логаут меняет вердикт isDevUser — перечитать оверрайды.
      emitDevSettingsChange();
      if (session?.user) {
        currentUserId.current = session.user.id;
        fetchTrustStatus(session.user.id);
        checkAbandonedWalk(session.user.id);
        flushPendingWalksOnce();
      } else {
        currentUserId.current = null;
        setIsTrusted(false);
        setConfirmedCount(0);
      }
    });
    return () => data.subscription.unsubscribe();
  }, []);

  const setLang = useCallback((newLang: Lang) => {
    setLangState(newLang);
    saveLang(newLang);
  }, []);

  const tFn = useCallback(
    (key: string, vars?: Record<string, string | number>) => translate(key, lang, vars),
    [lang]
  );

  // №6 «С днём рождения»: пересобрать расписание при старте, при входе/выходе
  // (гость → снять всё) и при смене языка (тексты зашиты в уведомление).
  useEffect(() => {
    void syncBirthdayNotifications(tFn);
  }, [tFn, isGuest]);

  // Push-токен для серверных пушей: записать после входа / при старте с живой
  // сессией / при смене языка (язык хранится рядом с токеном — на нём сервер
  // пишет текст). Гостю не нужен; разрешение здесь не запрашивается.
  useEffect(() => {
    if (!isGuest) void syncPushToken(lang);
  }, [lang, isGuest]);

  return (
    <AppContext.Provider
      value={{
        lang,
        rtl: isRTL(lang),
        setLang,
        t: tFn,
        heatData,
        chipSeason,
        isHeatLoading,
        isWalking,
        setIsWalking,
        isGuest,
        setIsGuest,
        isTrusted,
        confirmedCount,
        refreshTrustStatus,
        radius,
        setRadius,
        activeCategories,
        toggleCategory,
        userLocation,
        setUserLocation,
        abandonedWalk,
        clearAbandonedWalk,
        autoFinishedWalk,
        clearAutoFinishedWalk,
        feelsLikeC,
        weatherDescription,
        weatherIcon,
        hourlyForecast,
        sunsetEpoch,
        isFallbackLocation,
        heatOverrideActive,
        realSurfaceTempC,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp(): AppState {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
