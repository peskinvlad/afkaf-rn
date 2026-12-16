import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Image,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { Pencil } from 'lucide-react-native';
import { useApp } from '../hooks/useApp';
import { Lang } from '../i18n';
import { useBadges } from '../hooks/useBadges';
import { useFriends } from '../hooks/useFriends';
import { BADGES } from '../constants/badges';
import { supabase } from '../lib/supabase';
import { fetchMyDogs } from '../lib/myDogs';
import { getDogWalksFeed, getMyDogsStats, type DogStats } from '../lib/dogSharing';
import { resolveBreedLabel } from '../lib/breeds';
import { formatDogAgeDisplay } from '../lib/dogAge';
import { clearLocalUserData } from '../lib/localReset';
import { unregisterPushToken } from '../lib/pushToken';
import { useToast } from '../components/Toast';
import { useTypography } from '../theme/fonts';
import { colors, radii, shadows } from '../theme/tokens';
import { sanitizeDogTraits } from '../lib/dogTraits';

// ── Types ──────────────────────────────────────────────────────────────────────
interface Profile {
  id: string;
  display_name: string | null;
  // Virtual field — NOT a column in the DB `profiles` table. Synthesized at
  // runtime from the OAuth session's user_metadata; never selected or written.
  google_avatar_url: string | null;
  created_at: string;
}

interface Dog {
  id: string;
  name: string | null;
  breed: string | null;
  age: string | null;              // legacy free-text age; still written for old builds
  birth_date: string | null;       // 'YYYY-MM-DD'; при approx — значащие только год+месяц (день=1)
  birth_date_approx: boolean | null;
  weight: string | null;
  gender: string | null;
  icon: string | null;
  photo_url: string | null;
  neutered: boolean | null;
  sociability: string | null;
  traits: string[] | null;
}

interface Walk {
  id: string;
  started_at: string;
  duration_s: number | null;   // null on rows written before the column existed
  duration_min: number | null; // legacy fallback for those rows
  distance_km: number | null;
  steps: number | null;
  // Только в общем списке (собака с совладельцами): кто гулял и с кем.
  is_me?: boolean;
  walker_name?: string | null;
  dog_name?: string | null;
}

interface Stats {
  walks: number;
  km: number;
  markers: number;
}


// ── Helpers ────────────────────────────────────────────────────────────────────
const DATE_LOCALE: Record<Lang, string> = { he: 'he-IL', en: 'en-US', ru: 'ru-RU' };

function formatMonthYear(iso: string, lang: Lang): string {
  return new Date(iso).toLocaleDateString(DATE_LOCALE[lang], { month: 'long', year: 'numeric' });
}

function formatDate(iso: string, lang: Lang): string {
  return new Date(iso).toLocaleDateString(DATE_LOCALE[lang], { day: 'numeric', month: 'short' });
}

function formatTime(iso: string, lang: Lang): string {
  return new Date(iso).toLocaleTimeString(DATE_LOCALE[lang], { hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatDuration(sec: number | null): string {
  if (!sec) return '—';
  const m = Math.floor(sec / 60);
  const h = Math.floor(m / 60);
  return h > 0 ? `${h}h ${m % 60}m` : `${m}m`;
}

// ── Screen ─────────────────────────────────────────────────────────────────────
interface Props { navigation: any }

export function ProfileScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const { t, lang, isGuest, isTrusted, confirmedCount, refreshTrustStatus } = useApp();
  const { earnedIds: earnedBadgeIds, refresh: refreshBadges } = useBadges();
  const { friends } = useFriends();
  const { showToast } = useToast();
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);

  const [loading, setLoading]         = useState(true);
  const [profile, setProfile]         = useState<Profile | null>(null);
  const [dogs, setDogs]               = useState<Dog[]>([]);
  const [recentWalks, setRecentWalks] = useState<Walk[]>([]);
  // Собаки с совладельцами: общий список прогулок (мои + совладельцев, без
  // маршрута) и итоги по собаке. Пусто/ null — обычный личный список.
  const [dogStats, setDogStats] = useState<DogStats[]>([]);
  const [sharedWalks, setSharedWalks] = useState<Walk[] | null>(null);
  const [walksFilter, setWalksFilter] = useState<'all' | 'mine'>('all');
  const [stats, setStats]             = useState<Stats>({ walks: 0, km: 0, markers: 0 });

  // ── Load all data ───────────────────────────────────────────────────────────
  const loadData = useCallback(() => {
    const run = async () => {
    setLoading(true);
    const { data: { session } } = await supabase.auth.getSession();
    const userId = session?.user?.id;
    if (!userId) { setLoading(false); return; }

    // Profile
    const meta = session?.user?.user_metadata;
    const googleAvatarUrl: string | null = meta?.avatar_url ?? meta?.picture ?? null;

    const { data: profileData } = await supabase
      .from('profiles')
      .select('id, display_name, created_at')
      .eq('id', userId)
      .maybeSingle();

    // If no profile row yet, build one from OAuth metadata
    if (!profileData) {
      const synth: Profile = {
        id: userId,
        display_name: meta?.full_name ?? meta?.name ?? null,
        google_avatar_url: googleAvatarUrl,
        created_at: session?.user?.created_at ?? new Date().toISOString(),
      };
      setProfile(synth);
    } else {
      setProfile({ ...(profileData as Omit<Profile, 'google_avatar_url'>), google_avatar_url: googleAvatarUrl });
    }

    // Dogs
    const { data: dogsData } = await fetchMyDogs<Dog>(
      userId,
      'id, name, breed, age, birth_date, birth_date_approx, weight, gender, icon, photo_url, neutered, sociability, traits',
    );
    setDogs(dogsData ?? []);

    // Recent walks (last 10)
    const { data: walksData } = await supabase
      .from('walk_history')
      .select('id, started_at, duration_s, duration_min, distance_km, steps')
      .eq('user_id', userId)
      .order('started_at', { ascending: false })
      .limit(10);
    setRecentWalks((walksData ?? []) as Walk[]);

    // Общий список — только если хоть у одной моей собаки есть совладелец.
    const dStats = await getMyDogsStats();
    setDogStats(dStats);
    if (dStats.some((d) => d.members > 1)) {
      const feed = await getDogWalksFeed(30);
      setSharedWalks(feed);
    } else {
      setSharedWalks(null);
    }

    // Stats: walk count + km sum
    const { count: walkCount } = await supabase
      .from('walk_history')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', userId);

    // Сумма км — только по засчитанным прогулкам (как км-бейджи, см. lib/badges):
    // невалидные (< 0.3 км / < 5 мин) в общий километраж профиля не идут.
    const { data: kmData } = await supabase
      .from('walk_history')
      .select('distance_km')
      .eq('user_id', userId)
      .eq('is_valid', true);
    const totalKm = (kmData ?? []).reduce((s, r) => s + (r.distance_km ?? 0), 0);

    // Marker count
    const { count: markerCount } = await supabase
      .from('markers')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', userId);

    setStats({
      walks:   walkCount ?? 0,
      km:      totalKm,
      markers: markerCount ?? 0,
    });

    setLoading(false);
    };
    run();
  }, []);

  // Reload whenever screen gains focus (e.g. returning from DogProfileScreen)
  useFocusEffect(useCallback(() => {
    loadData();
    refreshTrustStatus();
    refreshBadges();
  }, [loadData]));

  // ── Logout ──────────────────────────────────────────────────────────────────
  function handleLogout() {
    Alert.alert(
      t('profile.logoutConfirmTitle'),
      t('profile.logoutConfirmBody'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('profile.logout'),
          style: 'destructive',
          onPress: async () => {
            await unregisterPushToken(); // до signOut: потом сервер не узнает, чей токен
            const { error } = await supabase.auth.signOut();
            await clearLocalUserData(); // home zone / queued walks / dev overrides
            navigation.reset({ index: 0, routes: [{ name: 'Main' }] });
            // Тост только при успешном выходе; при ошибке поведение прежнее
            // (всё равно чистим и уводим на Main, но без подтверждения).
            if (!error) showToast(t('toastSignedOut'));
          },
        },
      ],
    );
  }

  // ── Delete account (Apple 5.1.1(v)) ─────────────────────────────────────────
  // Two-step confirm → delete-account edge function → sign out. The function
  // deletes the auth.users row under the service role; everything the user owns
  // FK-cascades from it.
  const [deleting, setDeleting] = useState(false);

  function handleDeleteAccount() {
    Alert.alert(
      t('profile.deleteConfirmTitle'),
      t('profile.deleteConfirmBody'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('profile.deleteConfirmCta'), style: 'destructive', onPress: confirmDeleteAccount },
      ],
    );
  }

  function confirmDeleteAccount() {
    Alert.alert(
      t('profile.deleteFinalTitle'),
      t('profile.deleteFinalBody'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('profile.deleteFinalCta'), style: 'destructive', onPress: runDeleteAccount },
      ],
    );
  }

  async function runDeleteAccount() {
    if (deleting) return;
    setDeleting(true);
    try {
      const { error } = await supabase.functions.invoke('delete-account', { method: 'POST' });
      if (error) {
        // supabase-js reports a non-2xx as a generic FunctionsHttpError; the
        // real message is in the Response it carries on .context. Surface it
        // instead of the generic wrapper — never swallow the failure.
        let msg = error.message;
        try {
          const body = await (error as any).context?.json?.();
          if (body?.error) msg = body.error;
        } catch { /* keep the generic message */ }
        setDeleting(false);
        Alert.alert(t('profile.deleteError'), msg);
        return;
      }
      await unregisterPushToken(); // строка на сервере уже удалена каскадом — чистим локальное
      await supabase.auth.signOut();
      await clearLocalUserData(); // home zone / queued walks / dev overrides
      navigation.reset({ index: 0, routes: [{ name: 'Main' }] });
    } catch (e) {
      setDeleting(false);
      Alert.alert(t('profile.deleteError'), e instanceof Error ? e.message : String(e));
    }
  }

  // ── Trust status (from AppContext — single RPC call per session) ────────────
  const trustProgress = Math.min(confirmedCount / 3, 1);

  // ── Render ──────────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <View style={[styles.root, styles.centered, { paddingTop: insets.top }]}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  const displayName = profile?.display_name ?? t('profile.anonymous');
  const memberSince = profile?.created_at ? formatMonthYear(profile.created_at, lang) : '—';

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      {/* ── Nav bar ── */}
      <View style={styles.navbar}>
        <TouchableOpacity style={styles.navBtn} onPress={() => navigation.goBack()} activeOpacity={0.8}>
          <Text style={styles.navBtnTxt}>‹</Text>
        </TouchableOpacity>
        <Text style={styles.navTitle}>{t('profile.title')}</Text>
        {/* Edit button hidden — no editable user-profile fields yet (display_name comes from Google, avatar too).
            Re-add once Settings screen has real content to navigate to. */}
        <View style={styles.navBtnRight} />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 24 }]}
        showsVerticalScrollIndicator={false}
      >
        {isGuest ? (
          /* ── Guest — no stats/dogs/badges to show, just a warm invite ── */
          <View style={styles.guestSection}>
            <View style={[styles.avatarWrap, styles.guestAvatar]}>
              <Text style={styles.guestAvatarEmoji}>👤</Text>
            </View>
            <Text style={styles.guestTitle}>{t('profile.guestEmpty.title')}</Text>
            <TouchableOpacity
              style={styles.guestBtn}
              onPress={() => navigation.navigate('Register')}
              activeOpacity={0.85}
            >
              <Text style={styles.guestBtnTxt}>{t('profile.guestEmpty.cta')}</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            {/* ── Avatar + user info ── */}
            <View style={styles.heroSection}>
              <View style={styles.avatarWrap}>
                <AvatarView
                  googleUrl={profile?.google_avatar_url ?? null}
                  size={88}
                />
              </View>

              <Text style={styles.displayName}>{displayName}</Text>

              {/* Trust badge */}
              <View style={[styles.trustBadge, isTrusted && styles.trustBadgeTrusted]}>
                <Text style={[styles.trustBadgeTxt, isTrusted && styles.trustBadgeTxtTrusted]}>
                  ⭐ {isTrusted ? t('profile.trust.trusted') : t('profile.trust.beginner')}
                </Text>
              </View>

              <Text style={styles.memberSince}>{t('profile.memberSince')} {memberSince}</Text>
            </View>

            {/* ── Trust progress (Beginner only) ── */}
            {!isTrusted && (
              <View style={[styles.card, styles.trustCard]}>
                <Text style={styles.trustCardTitle}>{t('profile.trust.progressTitle')}</Text>
                <View style={styles.trustBarBg}>
                  <View style={[styles.trustBarFill, { width: `${trustProgress * 100}%` }]} />
                </View>
                <Text style={styles.trustCardHint}>{t('profile.trust.hint')}</Text>
              </View>
            )}

            {/* ── Stats row ── */}
            <View style={[styles.card, styles.statsRow]}>
              <StatCol value={String(stats.walks)}        label={t('profile.stats.walks')} />
              <View style={styles.statDivider} />
              <StatCol value={stats.km.toFixed(1)}        label={t('profile.stats.km')} />
              <View style={styles.statDivider} />
              <StatCol value={String(stats.markers)}      label={t('profile.stats.markers')} />
              <View style={styles.statDivider} />
              <StatCol
                value={String(friends.length)}
                label={t('profile.stats.friends')}
                onPress={() => navigation.navigate('Friends')}
              />
            </View>

            {/* ── My dog(s) ── */}
            <SectionHeader title={t('profile.myDog')} />
            {dogs.map((dog) => (
              <DogCard
                key={dog.id}
                dog={dog}
                shared={dogStats.find((d) => d.dog_id === dog.id && d.members > 1) ?? null}
                onEdit={() => navigation.navigate('DogProfile', { dogId: dog.id })}
                t={t}
                lang={lang}
              />
            ))}
            <TouchableOpacity
              style={styles.addDogBtn}
              onPress={() => navigation.navigate('DogProfile')}
              activeOpacity={0.8}
            >
              <Text style={styles.addDogTxt}>+ {t('profile.addDog')}</Text>
            </TouchableOpacity>

            {/* ── Achievements — personal milestones, not a leaderboard ── */}
            <SectionHeader title={t('profile.badges.title')} />
            <View style={[styles.card, styles.badgesGrid]}>
              {BADGES.map((badge) => {
                const earned = earnedBadgeIds.has(badge.id);
                return (
                  <View key={badge.id} style={[styles.badgeCell, !earned && styles.badgeCellLocked]}>
                    <Text style={styles.badgeCellEmoji}>{badge.emoji}</Text>
                    <Text
                      style={[styles.badgeCellLabel, !earned && styles.badgeCellLabelLocked]}
                      numberOfLines={2}
                    >
                      {t(badge.titleKey)}
                    </Text>
                  </View>
                );
              })}
            </View>

            {/* ── Recent walks ── */}
            {sharedWalks !== null && sharedWalks.length > 0 ? (
              <>
                <SectionHeader title={t('profile.recentWalks')} />
                <View style={styles.walksFilter} accessibilityRole="tablist">
                  {(['all', 'mine'] as const).map((f) => (
                    <TouchableOpacity
                      key={f}
                      style={[styles.walksFilterBtn, walksFilter === f && styles.walksFilterBtnOn]}
                      onPress={() => setWalksFilter(f)}
                      activeOpacity={0.8}
                      accessibilityRole="tab"
                      accessibilityState={{ selected: walksFilter === f }}
                    >
                      <Text style={[styles.walksFilterTxt, walksFilter === f && styles.walksFilterTxtOn]}>
                        {t(f === 'all' ? 'profile.walks.all' : 'profile.walks.mine')}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
                {sharedWalks
                  .filter((w) => walksFilter === 'all' || w.is_me)
                  .slice(0, 10)
                  .map((w) => (
                    <WalkRow key={w.id} walk={w} t={t} lang={lang} showDog={dogs.length > 1} />
                  ))}
              </>
            ) : recentWalks.length > 0 && (
              <>
                <SectionHeader title={t('profile.recentWalks')} />
                {recentWalks.map((w) => (
                  <WalkRow key={w.id} walk={w} t={t} lang={lang} />
                ))}
              </>
            )}

            {/* ── Logout ── */}
            <TouchableOpacity style={styles.logoutBtn} onPress={handleLogout} activeOpacity={0.8}>
              <Text style={styles.logoutTxt}>{t('profile.logout')}</Text>
            </TouchableOpacity>

            {/* ── Delete account (Apple requirement) ── */}
            <TouchableOpacity
              style={styles.deleteAccountBtn}
              onPress={handleDeleteAccount}
              activeOpacity={0.8}
              disabled={deleting}
            >
              {deleting
                ? <ActivityIndicator color="#9b1c1c" />
                : <Text style={styles.deleteAccountTxt}>{t('profile.deleteAccount')}</Text>}
            </TouchableOpacity>
          </>
        )}
      </ScrollView>

    </View>
  );
}

// ── Sub-components ─────────────────────────────────────────────────────────────

function AvatarView({ googleUrl, size }: { googleUrl: string | null; size: number }) {
  const r = size / 2;
  if (googleUrl) {
    return <Image source={{ uri: googleUrl }} style={{ width: size, height: size, borderRadius: r }} />;
  }
  return (
    <View style={{ width: size, height: size, borderRadius: r, backgroundColor: '#e8f0e6', alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ fontSize: size * 0.45 }}>👤</Text>
    </View>
  );
}

function SectionHeader({ title }: { title: string }) {
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);
  return <Text style={styles.sectionHeader}>{title}</Text>;
}

function StatCol({ value, label, onPress }: { value: string; label: string; onPress?: () => void }) {
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);
  const body = (
    <>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </>
  );
  if (onPress) {
    return (
      <TouchableOpacity style={styles.statCol} onPress={onPress} activeOpacity={0.7}>
        {body}
      </TouchableOpacity>
    );
  }
  return <View style={styles.statCol}>{body}</View>;
}

function DogCard({ dog, shared, onEdit, t, lang }: { dog: Dog; shared?: DogStats | null; onEdit: () => void; t: (k: string, vars?: Record<string, string | number>) => string; lang: Lang }) {
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);
  const hasPhoto = !!dog.photo_url;
  const traitKeys = sanitizeDogTraits(dog.traits);
  const details  = [
    resolveBreedLabel(dog.breed, lang),
    formatDogAgeDisplay(dog, lang, t),
    dog.weight ? t('profile.dog.weight', { n: dog.weight }) : null,
  ].filter(Boolean).join(' · ');

  return (
    <View style={[styles.card, styles.dogCard]}>
      <View style={styles.dogTop}>
        {/* Avatar */}
        <View style={styles.dogAvatarWrap}>
          {hasPhoto
            ? <Image source={{ uri: dog.photo_url! }} style={styles.dogAvatar} />
            : <Text style={styles.dogAvatarEmoji}>{dog.icon ?? '🐕'}</Text>}
        </View>
        <View style={styles.dogInfo}>
          <Text style={styles.dogName}>{dog.name ?? t('profile.dog.unnamed')}</Text>
          {!!details && <Text style={styles.dogDetails}>{details}</Text>}
          {/* Общая собака: итоги по всем, кто с ней гуляет */}
          {!!shared && (
            <Text style={styles.dogShared}>
              {t('profile.dog.shared', { walks: shared.walks, km: shared.km.toFixed(1) })}
            </Text>
          )}
        </View>
        <TouchableOpacity style={styles.dogEditBtn} onPress={onEdit} activeOpacity={0.8} hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }} accessibilityRole="button" accessibilityLabel={t('a11y.editDog')}>
          <Pencil size={16} color={colors.textMuted} />
        </TouchableOpacity>
      </View>

      {/* Dog traits row */}
      <View style={styles.dogTraitsRow}>
        <DogTrait label={t('profile.dog.gender')}    value={dog.gender ? t(dog.gender === 'male' ? 'dogProfile.male' : 'dogProfile.female') : '—'} />
        <DogTrait label={t('profile.dog.neutered')}  value={dog.neutered == null ? '—' : dog.neutered ? t('common.yes') : t('common.no')} />
        <DogTrait label={t('profile.dog.character')} value={dog.sociability ? t('dogProfile.sociability.' + dog.sociability) : '—'} />
      </View>

      {/* Trait tags (only when the owner picked some) */}
      {traitKeys.length > 0 && (
        <View style={styles.dogTagsRow}>
          {traitKeys.map((k) => (
            <View key={k} style={styles.dogTag}>
              <Text style={styles.dogTagTxt} numberOfLines={1}>{t(`dogProfile.trait.${k}`)}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

function DogTrait({ label, value }: { label: string; value: string }) {
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);
  return (
    <View style={styles.dogTrait}>
      <Text style={styles.dogTraitLabel}>{label}</Text>
      <Text style={styles.dogTraitValue}>{value}</Text>
    </View>
  );
}

function WalkRow({ walk, t, lang, showDog }: { walk: Walk; t: (k: string, vars?: Record<string, string | number>) => string; lang: Lang; showDog?: boolean }) {
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);
  // Pre-duration_s rows only carry minutes — good enough for display
  const durationSec = walk.duration_s ?? (walk.duration_min != null ? walk.duration_min * 60 : null);
  return (
    <View style={[styles.card, styles.walkRow]}>
      <View style={styles.walkLeft}>
        <Text style={styles.walkDate}>{formatDate(walk.started_at, lang)}</Text>
        <Text style={styles.walkTime}>{formatTime(walk.started_at, lang)}</Text>
        {/* Чужая прогулка с общей собакой: кто гулял. Маршрута у таких строк нет. */}
        {walk.is_me === false && !!walk.walker_name && (
          <Text style={styles.walkWho} numberOfLines={1}>{walk.walker_name}</Text>
        )}
        {showDog && !!walk.dog_name && (
          <Text style={styles.walkDog} numberOfLines={1}>{walk.dog_name}</Text>
        )}
      </View>
      <View style={styles.walkStats}>
        <WalkStat value={formatDuration(durationSec)} label={t('summary.duration')} />
        <WalkStat value={walk.distance_km != null ? `${walk.distance_km.toFixed(2)} ${t('walk.summary.km')}` : '—'} label={t('summary.distance')} />
        <WalkStat value={walk.steps != null ? String(walk.steps) : '—'} label={t('summary.steps')} />
      </View>
    </View>
  );
}

function WalkStat({ value, label }: { value: string; label: string }) {
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);
  return (
    <View style={styles.walkStatCol}>
      <Text style={styles.walkStatValue}>{value}</Text>
      <Text style={styles.walkStatLabel}>{label}</Text>
    </View>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────
const makeStyles = (ty: ReturnType<typeof useTypography>) => StyleSheet.create({
  // Общий список прогулок (собака с совладельцами)
  walksFilter: {
    flexDirection: 'row',
    alignSelf: 'flex-start',
    backgroundColor: colors.card,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 3,
    marginBottom: 8,
  },
  walksFilterBtn: { minHeight: 38, paddingHorizontal: 16, borderRadius: 999, justifyContent: 'center' },
  walksFilterBtnOn: { backgroundColor: colors.primaryDark },
  walksFilterTxt: { fontSize: 13, fontFamily: ty.font.bodyBold, color: colors.textMuted },
  walksFilterTxtOn: { color: colors.white },
  walkWho: { fontSize: 12, fontFamily: ty.font.bodyBold, color: colors.primaryDark, marginTop: 2 },
  walkDog: { fontSize: 12, fontFamily: ty.font.body, color: colors.textMuted },
  dogShared: { fontSize: 12, fontFamily: ty.font.bodyBold, color: colors.primaryDark, marginTop: 2 },
  root: { flex: 1, backgroundColor: colors.surface },
  centered: { alignItems: 'center', justifyContent: 'center' },

  // Navbar
  navbar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingBottom: 8,
    backgroundColor: colors.surface,
  },
  navBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  navBtnRight: { minWidth: 44, height: 44, alignItems: 'flex-end', justifyContent: 'center', paddingHorizontal: 8 },
  navBtnTxt: { fontSize: 26, fontFamily: ty.font.body, color: colors.ink, lineHeight: 30, marginTop: -2 },
  navTitle: { flex: 1, textAlign: 'center', fontSize: 17, fontFamily: ty.font.heading, color: colors.ink, letterSpacing: -0.3 },

  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 16, gap: 12 },

  // Guest empty state
  guestSection: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    paddingVertical: 60,
    paddingHorizontal: 24,
  },
  guestAvatar: {
    width: 88, height: 88, borderRadius: 44,
    backgroundColor: '#e8f0e6',
    alignItems: 'center', justifyContent: 'center',
  },
  guestAvatarEmoji: { fontSize: 40 },
  guestTitle: {
    fontSize: 15,
    fontFamily: ty.font.body,
    color: colors.textSecondary,
    textAlign: 'center',
    lineHeight: 21,
  },
  guestBtn: {
    backgroundColor: colors.primary,
    borderRadius: radii.lg,
    paddingHorizontal: 28,
    paddingVertical: 14,
    marginTop: 4,
  },
  guestBtnTxt: { fontSize: 15, fontFamily: ty.font.heading, color: colors.white },

  // Hero
  heroSection: { alignItems: 'center', gap: 8, paddingVertical: 12 },
  avatarWrap: { position: 'relative' },
  avatarEdit: {
    position: 'absolute', bottom: 0, right: 0,
    width: 26, height: 26, borderRadius: 13,
    backgroundColor: colors.primary,
    alignItems: 'center', justifyContent: 'center',
  },
  avatarEditTxt: { fontSize: 13, fontFamily: ty.font.body, color: colors.white },
  displayName: { fontSize: 20, fontFamily: ty.font.display, color: colors.ink, letterSpacing: -0.4 },

  // Trust badge
  trustBadge: {
    paddingHorizontal: 12, paddingVertical: 5,
    borderRadius: radii.full,
    backgroundColor: '#e8f0e6',
  },
  trustBadgeTrusted: { backgroundColor: '#fef3c7' },
  trustBadgeTxt: { fontSize: 13, fontFamily: ty.font.heading, color: '#2c5f25' },
  trustBadgeTxtTrusted: { color: '#92580a' },
  memberSince: { fontSize: 12, fontFamily: ty.font.body, color: colors.textMuted },

  // Trust progress card
  trustCard: { gap: 8 },
  trustCardTitle: { fontSize: 14, fontFamily: ty.font.heading, color: colors.ink },
  trustBarBg: {
    height: 6, borderRadius: 3,
    backgroundColor: colors.border,
    overflow: 'hidden',
  },
  trustBarFill: {
    height: 6, borderRadius: 3,
    backgroundColor: colors.primary,
  },
  trustCardHint: { fontSize: 12, fontFamily: ty.font.body, color: colors.textMuted, lineHeight: 17 },

  // Card base
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: 16,
    ...shadows.sm,
  },

  // Stats
  statsRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 4 },
  statCol: { flex: 1, alignItems: 'center', gap: 4 },
  statValue: { fontSize: 22, fontFamily: ty.font.display, color: colors.ink, letterSpacing: -0.5 },
  statLabel: { fontSize: 11, fontFamily: ty.font.bodyBold, color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.5 },
  statDivider: { width: 1, height: 32, backgroundColor: colors.border },

  // Section header
  sectionHeader: {
    fontSize: 12, fontFamily: ty.font.heading,
    color: colors.textMuted,
    textTransform: 'uppercase', letterSpacing: 0.8,
    marginTop: 4,
  },

  // Dog card
  dogCard: { gap: 12 },
  dogTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  dogAvatarWrap: {
    width: 52, height: 52, borderRadius: 26,
    backgroundColor: '#e8f0e6',
    alignItems: 'center', justifyContent: 'center',
    overflow: 'hidden',
  },
  dogAvatar: { width: 52, height: 52 },
  dogAvatarEmoji: { fontSize: 28 },
  dogInfo: { flex: 1, gap: 2 },
  dogName: { fontSize: 16, fontFamily: ty.font.heading, color: colors.ink },
  dogDetails: { fontSize: 13, fontFamily: ty.font.body, color: colors.textMuted },
  dogEditBtn: {
    width: 34, height: 34, borderRadius: radii.sm,
    backgroundColor: colors.surface,
    alignItems: 'center', justifyContent: 'center',
  },
  dogTraitsRow: { flexDirection: 'row' },
  dogTrait: { flex: 1, alignItems: 'center', gap: 3 },
  dogTraitLabel: { fontSize: 11, fontFamily: ty.font.heading, color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.5 },
  dogTraitValue: { fontSize: 13, fontFamily: ty.font.bodyBold, color: colors.ink },
  dogTagsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 12, justifyContent: 'center' },
  dogTag: { paddingVertical: 5, paddingHorizontal: 10, borderRadius: radii.full, backgroundColor: colors.primaryLight },
  dogTagTxt: { fontSize: 12, fontFamily: ty.font.bodyBold, color: colors.primary },

  // Achievements grid
  badgesGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  badgeCell: {
    flexBasis: '22%',
    minWidth: 70,
    alignItems: 'center',
    gap: 4,
    paddingVertical: 8,
  },
  badgeCellLocked: { opacity: 0.35 },
  badgeCellEmoji: { fontSize: 26 },
  badgeCellLabel: {
    fontSize: 11,
    fontFamily: ty.font.bodyBold,
    color: colors.ink,
    textAlign: 'center',
    lineHeight: 13,
  },
  badgeCellLabelLocked: { color: colors.textMuted },

  // Add dog
  addDogBtn: {
    borderWidth: 1.5, borderColor: colors.border, borderStyle: 'dashed',
    borderRadius: radii.lg, paddingVertical: 14,
    alignItems: 'center', backgroundColor: colors.card,
  },
  addDogTxt: { fontSize: 14, fontFamily: ty.font.bodyBold, color: colors.textMuted },

  // Logout
  logoutBtn: {
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 8,
  },
  logoutTxt: { fontSize: 14, fontFamily: ty.font.bodyBold, color: '#9b1c1c' },

  // Delete account — destructive, set apart from logout
  deleteAccountBtn: { paddingVertical: 12, alignItems: 'center', marginTop: 2, minHeight: 44, justifyContent: 'center' },
  deleteAccountTxt: { fontSize: 13, fontFamily: ty.font.heading, color: '#9b1c1c', textDecorationLine: 'underline' },

  // Walk row
  walkRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10 },
  walkLeft: { gap: 2 },
  walkDate: { fontSize: 14, fontFamily: ty.font.heading, color: colors.ink },
  walkTime: { fontSize: 12, fontFamily: ty.font.body, color: colors.textMuted },
  walkStats: { flex: 1, flexDirection: 'row', justifyContent: 'flex-end', gap: 16 },
  walkStatCol: { alignItems: 'center', gap: 2 },
  walkStatValue: { fontSize: 14, fontFamily: ty.font.heading, color: colors.ink },
  walkStatLabel: { fontSize: 11, fontFamily: ty.font.bodyBold, color: colors.textMuted, textTransform: 'uppercase' },

  // Avatar modal
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  modalSheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    padding: 20,
    gap: 12,
  },
  modalTitle: { fontSize: 17, fontFamily: ty.font.heading, color: colors.ink, letterSpacing: -0.3 },
  modalSubLabel: { fontSize: 12, fontFamily: ty.font.heading, color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.8, marginTop: 4 },
  modalRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4 },
  modalThumb: { width: 44, height: 44, borderRadius: 22 },
  modalThumbPlaceholder: {
    width: 44, height: 44, borderRadius: 22,
    backgroundColor: colors.surface,
    alignItems: 'center', justifyContent: 'center',
  },
  modalRowTxt: { fontSize: 15, fontFamily: ty.font.bodyBold, color: colors.ink },
  emojiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  emojiBtn: {
    width: 48, height: 48, borderRadius: radii.sm,
    backgroundColor: colors.surface,
    borderWidth: 1.5, borderColor: colors.border,
    alignItems: 'center', justifyContent: 'center',
  },
  emojiBtnSelected: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  emojiTxt: { fontSize: 24 },
});
