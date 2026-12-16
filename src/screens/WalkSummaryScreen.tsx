import React, { useEffect, useMemo, useRef } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Share,
  Platform,
} from 'react-native';
import MapView, { PROVIDER_DEFAULT, Polyline } from 'react-native-maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../hooks/useApp';
import { useTypography, FontRole } from '../theme/fonts';
import { colors, radii, shadows } from '../theme/tokens';
import { BADGES } from '../constants/badges';
import { HeatStatus, HEAT_DANGER_ABOVE_C } from '../lib/heat';
import { pickWalkVerdict, VERDICT_TITLE_KEY } from '../lib/walkVerdict';
import { MAP_CAMERA_ZOOM_RANGE } from '../lib/mapConfig';
import { AutoFinishReason, formatClock } from '../lib/autoFinish';
import { getMapbox } from '../lib/mapbox';
import { useMapEngine, OLD_MAP_ALLOWED } from '../lib/mapEngine';
import { MapUnavailable } from '../components/MapUnavailable';
import { MapboxTrackMap } from '../components/mapbox/MapboxTrackMap';

interface RouteCoord { latitude: number; longitude: number; }

interface Props {
  navigation: any;
  route: any;
}

export function WalkSummaryScreen({ navigation, route }: Props) {
  const {
    duration = 0, steps = 0, distanceKm = 0, routeCoordinates = [],
    isValidWalk = false, newBadgeIds = [],
    isPersonalBest = false, heatStatusAtFinish = 'ok',
    autoFinishReason = null, autoFinishedAt = null,
    devTrack = null,
  }: {
    duration: number; steps: number; distanceKm: number; routeCoordinates: RouteCoord[];
    isValidWalk?: boolean; newBadgeIds?: string[];
    // Оба зафиксированы в WalkScreen.handleFinish — здесь ничего не
    // пересчитывается, погода не перечитывается.
    isPersonalBest?: boolean; heatStatusAtFinish?: HeatStatus;
    // Прогулку закончил детектор (lib/autoFinish), итог обрезан по T.
    autoFinishReason?: AutoFinishReason | null; autoFinishedAt?: string | null;
    // Только для DEV_USER_IDS (WalkScreen.buildDevTrack): профиль GPS + качество
    // трека этого эксперимента с батареей.
    devTrack?: { profile: 'current' | 'eco'; received: number; accepted: number } | null;
  } = route.params ?? {};
  const newBadges = newBadgeIds.map((id: string) => BADGES.find((b) => b.id === id)).filter(Boolean) as typeof BADGES;
  const insets = useSafeAreaInsets();
  const { t, lang, isGuest, setIsWalking } = useApp();
  // Какая карта рисует трек: старая (Apple) или Mapbox — решает useMapEngine
  // (lib/mapEngine.ts). Mapbox-версия живёт рядом, старая не тронута.
  const mapEngine = useMapEngine();
  const Mapbox = mapEngine === 'mapbox' ? getMapbox() : null;
  const { font } = useTypography();
  const styles = useMemo(() => makeStyles(font), [font]);
  const mapRef = useRef<MapView>(null);

  // Fit map to route after render
  useEffect(() => {
    const isAndroid = Platform.OS === 'android';
    const id = setTimeout(() => {
      const map = mapRef.current;
      if (!map) return;
      if (routeCoordinates.length > 1) {
        map.fitToCoordinates(routeCoordinates, {
          edgePadding: { top: 40, right: 40, bottom: 40, left: 40 },
          animated: false,
        });
        // Android: очень короткий трек (~20 м) fit'ится до максимума → серая
        // подложка (нет тайлов на таком зуме). Ограничиваем зум до 18
        // (охват ~150-190 м). animateCamera с одним `zoom` безопасен: берёт
        // остальное из текущей камеры (MapView.java animateToCamera, hasKey).
        if (isAndroid) {
          map.getCamera().then((cam) => {
            if (cam && typeof cam.zoom === 'number' && cam.zoom > 18) {
              map.animateCamera({ zoom: 18 }, { duration: 0 });
            }
          }).catch(() => {});
        }
      } else if (isAndroid) {
        // Пустой трек (0-1 точка): на Android initialRegion остаётся на фолбэке
        // зума 10 (весь Гуш-Дан). Центрируем на известной точке (последний фикс
        // или стартовая), zoom 16. iOS остаётся на initialRegion (delta 0.01).
        map.animateCamera({ center, zoom: 16 }, { duration: 0 });
      }
    }, 300);
    return () => clearTimeout(id);
  }, []);

  // Вердикт — чистый маппинг по входам, зафиксированным на момент завершения.
  const verdict = pickWalkVerdict({
    isValidWalk,
    hasNewBadge: newBadges.length > 0,
    isPersonalBest,
    heatStatus: heatStatusAtFinish,
  });
  const dogName = t('walk.summary.yourDog');
  const verdictText = t(VERDICT_TITLE_KEY[verdict], { name: dogName });

  // Formatted stats
  const mins = Math.floor(duration / 60);
  const kmStr = distanceKm.toFixed(2);

  // Map center
  const center = routeCoordinates.length > 0
    ? routeCoordinates[Math.floor(routeCoordinates.length / 2)]
    : { latitude: 32.0559, longitude: 34.7722 };

  function handleDone() {
    setIsWalking(false);
    navigation.reset({ index: 0, routes: [{ name: 'Main' }] });
  }

  function handleShare() {
    Share.share({ message: t('walk.summary.shareMessage', { verdict: verdictText, km: kmStr, mins }) });
  }

  return (
    <View style={styles.container}>

      {/* ── MAP (top half) ── */}
      <View style={styles.mapSection}>
        {Mapbox ? (
          <MapboxTrackMap
            Mapbox={Mapbox}
            lang={lang}
            route={routeCoordinates}
            fallbackCenter={center}
            topInset={insets.top + 100}
          />
        ) : !OLD_MAP_ALLOWED ? (
        <MapUnavailable />
        ) : (
        <MapView
          ref={mapRef}
          style={StyleSheet.absoluteFill}
          provider={PROVIDER_DEFAULT}
          initialRegion={{ ...center, latitudeDelta: 0.01, longitudeDelta: 0.01 }}
          cameraZoomRange={MAP_CAMERA_ZOOM_RANGE}
          scrollEnabled={false}
          zoomEnabled={false}
          pitchEnabled={false}
          rotateEnabled={false}
          showsUserLocation={false}
          showsCompass={false}
          toolbarEnabled={false}
        >
          {routeCoordinates.length > 1 && (
            <Polyline
              coordinates={routeCoordinates}
              strokeColor="#2c5f25"
              strokeWidth={4}
            />
          )}
        </MapView>
        )}

        {/* Complete chip — top center */}
        <View style={[styles.completeChip, { top: insets.top + 12 }]}>
          <Text style={styles.completeChipTxt}>{t('walk.summary.complete')}</Text>
        </View>

        {/* Map top row — под «complete»-пиллом. Раньше сидел внизу и перекрывал
            нижние углы карты, где Apple рисует логотип (слева) и Legal (справа). */}
        <View style={[styles.mapTopRow, { top: insets.top + 52 }]}>
          {/* Distance chip — bottom left */}
          <View style={[styles.distanceChip, shadows.sm]}>
            <Text style={styles.distanceTxt}>{kmStr} {t('walk.summary.km')}</Text>
          </View>

          {/* Share button — bottom right */}
          <TouchableOpacity
            style={[styles.shareBtn, shadows.sm]}
            hitSlop={{ top: 4, right: 4, bottom: 4, left: 4 }}
            onPress={handleShare}
            activeOpacity={0.8}
          >
            <Text style={styles.shareTxt}>↑</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* ── CONTENT ── */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 16 }]}
        showsVerticalScrollIndicator={false}
      >
        {/* Вердикт */}
        <View style={styles.emotionRow}>
          <Text style={styles.emotionTxt}>{verdictText}</Text>
          {/* Условие было `!isGuest && isValidWalk`, то есть чип «личный
              рекорд» висел на каждой засчитанной прогулке залогиненного
              пользователя — и врал. Теперь только настоящий рекорд,
              посчитанный по walk_history на момент завершения. */}
          {isPersonalBest && (
            <View style={styles.personalBestChip}>
              <Text style={styles.personalBestTxt}>{t('walk.summary.personalBest')}</Text>
            </View>
          )}
        </View>

        {autoFinishReason != null && autoFinishedAt != null && (
          <View style={styles.autoCard}>
            <Text style={styles.autoTxt}>
              {t(`walk.summary.autoFinished.${autoFinishReason}`, {
                time: formatClock(new Date(autoFinishedAt).getTime()),
              })}
            </Text>
          </View>
        )}

        {/* Короткая прогулка в жару — объясняем, почему это правильно, а не
            недоработка. Порог берётся из lib/heat.ts, своей копии числа нет. */}
        {verdict === 'heatPraise' && (
          <View style={styles.praiseCard}>
            <Text style={styles.praiseTxt}>
              {t('walk.verdict.heatPraise.body', { c: HEAT_DANGER_ABOVE_C })}
            </Text>
          </View>
        )}

        {/* Stats */}
        <View style={styles.statsRow}>
          <StatCol value={kmStr}       label={t('walk.summary.km')} />
          <View style={styles.divider} />
          <StatCol value={String(mins)} label={t('walk.summary.min')} />
          <View style={styles.divider} />
          <StatCol value={String(steps)} label={t('walk.summary.steps')} />
        </View>

        {/* DEV-only: профиль GPS и качество трека (эксперимент с батареей). */}
        {devTrack && (
          <Text style={styles.devTrackTxt}>
            {`GPS: ${devTrack.profile === 'eco' ? 'Эконом · High/10 м' : 'Текущий · Best/5 м'} — точек ${devTrack.accepted}/${devTrack.received} (отброшено ${Math.max(0, devTrack.received - devTrack.accepted)})`}
          </Text>
        )}

        {/* New badges — soft cards, no confetti/sound, just a warm nod */}
        {isValidWalk && newBadges.map((badge) => (
          <View key={badge.id} style={styles.badgeCard}>
            <Text style={styles.badgeCardEmoji}>{badge.emoji}</Text>
            <Text style={styles.badgeCardTxt}>
              {t('badge.new_milestone', { name: t(badge.titleKey) })}
            </Text>
          </View>
        ))}

        {/* Guest soft-prompt — walk_history/badges are silently skipped for
            guests (no user_id to attach them to), so tell them instead of
            just losing the data with no explanation. No hard wall before
            the walk itself. */}
        {isGuest && (
          <View style={styles.guestCard}>
            <Text style={styles.guestCardTitle}>{t('walk.summary.guestSave.title')}</Text>
            <Text style={styles.guestCardBody}>{t('walk.summary.guestSave.body')}</Text>
            <TouchableOpacity
              style={styles.guestCardBtn}
              onPress={() => navigation.navigate('Register')}
              activeOpacity={0.85}
            >
              <Text style={styles.guestCardBtnTxt}>{t('walk.summary.guestSave.cta')}</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Done button */}
        <TouchableOpacity
          style={[styles.doneBtn, shadows.md]}
          onPress={handleDone}
          activeOpacity={0.85}
        >
          <Text style={styles.doneTxt}>{t('common.done')}</Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
}

// ── Stat column ────────────────────────────────────────────────────────────────
function StatCol({ value, label }: { value: string; label: string }) {
  const { font } = useTypography();
  const styles = useMemo(() => makeStyles(font), [font]);
  return (
    <View style={styles.statCol}>
      {/* Ограничиваем масштаб системного шрифта — см. WalkScreen.StatCol. */}
      <Text style={styles.statValue} maxFontSizeMultiplier={1.2} numberOfLines={1}>{value}</Text>
      <Text style={styles.statLabel} maxFontSizeMultiplier={1.2} numberOfLines={1}>{label}</Text>
    </View>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────
const makeStyles = (font: Record<FontRole, string>) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surface },

  // Map
  mapSection: { height: '50%' },

  completeChip: {
    position: 'absolute',
    alignSelf: 'center',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 30,
  },
  completeChipTxt: {
    backgroundColor: colors.white,
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderRadius: radii.full,
    fontSize: 14,
    fontFamily: font.heading,
    color: colors.primary,
    overflow: 'hidden',
    ...shadows.sm,
  },

  mapTopRow: {
    position: 'absolute',
    // top задаётся инлайном (insets.top + 52) — ниже центрального «complete»-пилла.
    left: 14,
    right: 14,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    zIndex: 30,
  },
  distanceChip: {
    backgroundColor: colors.card,
    borderRadius: radii.sm,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  distanceTxt: { fontSize: 15, fontFamily: font.heading, color: colors.ink },
  shareBtn: {
    width: 40,
    height: 40,
    borderRadius: radii.sm,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shareTxt: { fontSize: 18, fontFamily: font.body, color: colors.ink },

  // Scroll content
  scroll: { flex: 1 },
  scrollContent: {
    paddingTop: 20,
    paddingHorizontal: 16,
    gap: 20,
  },

  // Emotion
  emotionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  emotionTxt: {
    flex: 1,
    fontSize: 20,
    fontFamily: font.heading,
    color: colors.ink,
    letterSpacing: -0.3,
  },
  personalBestChip: {
    backgroundColor: colors.cautionBg,
    borderRadius: radii.full,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  personalBestTxt: {
    fontSize: 11,
    fontFamily: font.heading,
    color: colors.caution,
    letterSpacing: 0.2,
  },

  // Stats
  statsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    paddingVertical: 16,
    ...shadows.sm,
  },
  statCol: { flex: 1, alignItems: 'center', gap: 4 },
  statValue: {
    fontSize: 28,
    fontFamily: font.display,
    color: colors.ink,
    letterSpacing: -0.5,
  },
  statLabel: {
    fontSize: 11,
    fontFamily: font.bodyBold,
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  divider: { width: 1, height: 36, backgroundColor: colors.border },

  // DEV-строка (эксперимент с GPS-профилем) — мелкая, приглушённая, по центру.
  devTrackTxt: {
    fontSize: 12,
    color: colors.textMuted,
    textAlign: 'center',
    marginTop: -8,
  },

  // Похвала за короткую прогулку в жару — мягкая карточка, тон поддержки
  praiseCard: {
    backgroundColor: colors.safeBg,
    borderRadius: radii.lg,
    padding: 14,
  },
  praiseTxt: {
    fontSize: 14,
    fontFamily: font.bodyBold,
    color: colors.safe,
    lineHeight: 19,
  },

  autoCard: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: 14,
  },
  autoTxt: {
    fontSize: 14,
    fontFamily: font.bodyBold,
    color: colors.textSecondary,
    lineHeight: 19,
  },

  // New badge — soft, no confetti
  badgeCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.primaryLight,
    borderRadius: radii.lg,
    padding: 14,
  },
  badgeCardEmoji: { fontSize: 24 },
  badgeCardTxt: {
    flex: 1,
    fontSize: 14,
    fontFamily: font.heading,
    color: colors.primaryDark,
    lineHeight: 19,
  },

  // Guest soft-prompt
  guestCard: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    padding: 16,
    gap: 8,
  },
  guestCardTitle: {
    fontSize: 14,
    fontFamily: font.heading,
    color: colors.ink,
  },
  guestCardBody: {
    fontSize: 13,
    fontFamily: font.body,
    color: colors.textSecondary,
    lineHeight: 18,
  },
  guestCardBtn: {
    backgroundColor: colors.primary,
    borderRadius: radii.md,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 4,
  },
  guestCardBtnTxt: {
    fontSize: 14,
    fontFamily: font.heading,
    color: colors.white,
  },

  // Done button
  doneBtn: {
    backgroundColor: colors.primary,
    borderRadius: radii.lg,
    paddingVertical: 16,
    alignItems: 'center',
  },
  doneTxt: {
    fontSize: 17,
    fontFamily: font.heading,
    color: colors.white,
    letterSpacing: -0.3,
  },
});
