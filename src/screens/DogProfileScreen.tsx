import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Image,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Alert,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { toByteArray } from 'base64-js';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Pencil } from 'lucide-react-native';
import { useApp } from '../hooks/useApp';
import { useTermsConsent } from '../hooks/useTermsConsent';
import { containsProfanity } from '../lib/profanity';
import { syncBirthdayNotifications } from '../lib/birthdayNotif';
import { supabase } from '../lib/supabase';
import { isDevUser } from '../constants/dev';
import { useTypography } from '../theme/fonts';
import { colors, radii, shadows } from '../theme/tokens';
import { resolveBreedLabel } from '../lib/breeds';
import { BreedPickerModal } from '../components/BreedPickerModal';
import { BirthDatePickerModal } from '../components/BirthDatePickerModal';
import { approxDateFromAge, deriveLegacyAge, formatBirthField } from '../lib/birthDate';
import { DOG_TRAITS, MAX_DOG_TRAITS, sanitizeDogTraits, toggleDogTrait, type DogTrait } from '../lib/dogTraits';
import { logEvent } from '../lib/analytics';
import { DogOwnersSection } from '../components/DogOwnersSection';
import { ShareDogSheet } from '../components/ShareDogSheet';

// ── Constants ──────────────────────────────────────────────────────────────────
const DOG_ICONS = ['🐕', '🐩', '🐶', '🦮', '🐕‍🦺', '🐾', '🦴', '🐺'];

type Gender = 'male' | 'female';

interface Props {
  navigation: any;
  route?: { params?: { dogId?: string } };
}

// ── Screen ─────────────────────────────────────────────────────────────────────
export function DogProfileScreen({ navigation, route }: Props) {
  const insets = useSafeAreaInsets();
  const { t, lang } = useApp();
  const { ensureAccepted } = useTermsConsent();
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);

  // dogId present → edit mode (update), absent → create mode (insert)
  const dogId = route?.params?.dogId ?? null;

  // Photo
  const [photoUri, setPhotoUri]   = useState<string | null>(null);
  // Реальный MIME выбранного фото (из пикера) — надёжнее расширения URI.
  const [photoMime, setPhotoMime] = useState<string | null>(null);
  // true only after the user picks a NEW image this session. On edit, photoUri
  // is seeded with the existing remote https URL (see load effect) — that is not
  // a local file, so the upload must be skipped unless a fresh local image was
  // chosen. Reading a remote URL with FileSystem.readAsStringAsync throws and
  // used to blow up the whole save ("Не удалось сохранить").
  const [photoChanged, setPhotoChanged] = useState(false);
  const [selectedIcon, setIcon]   = useState(DOG_ICONS[0]);

  // Fields
  const [dogName, setDogName]     = useState('');
  const [breed, setBreed]         = useState('');
  // Birth date replaces the old free-text age. birthDate is 'YYYY-MM-DD' (or null);
  // birthApprox marks a month+year-only value. The legacy `age` column is still
  // written on save (derived in years) for builds that predate birth_date.
  const [birthDate, setBirthDate]     = useState<string | null>(null);
  const [birthApprox, setBirthApprox] = useState(false);
  const [weight, setWeight]       = useState('');
  // Поля с недопустимыми словами (Apple 1.2) — ошибка под полем, без сохранения.
  const [profane, setProfane] = useState<{ name?: boolean; breed?: boolean; weight?: boolean }>({});
  // Прокрутка к первому полю с ошибкой: y подписи поля внутри контента ScrollView
  // (подписи — прямые дети контента, так что onLayout даёт нужную координату).
  const scrollRef = useRef<ScrollView>(null);
  const fieldY = useRef<{ name?: number; breed?: number; weight?: number }>({});
  const [gender, setGender]       = useState<Gender>('male');
  const [neutered, setNeutered]   = useState(false);
  const [sociability, setSociability] = useState<'friendly' | 'neutral' | 'reactive'>('friendly');
  const [traits, setTraits] = useState<DogTrait[]>([]);

  const [saving, setSaving]         = useState(false);
  const [loadingDog, setLoadingDog] = useState(!!dogId);
  const [breedPickerOpen, setBreedPickerOpen] = useState(false);
  const [birthPickerOpen, setBirthPickerOpen] = useState(false);
  // Совладельцы (только при правке существующей собаки)
  const [inviteOpen, setInviteOpen] = useState(false);
  const [ownersRefresh, setOwnersRefresh] = useState(0);

  // ── Edit mode: load existing dog and prefill the form ──────────────────────
  useEffect(() => {
    if (!dogId) return;
    (async () => {
      setLoadingDog(true);
      const { data, error } = await supabase
        .from('dogs')
        .select('*')
        .eq('id', dogId)
        .maybeSingle();
      console.warn('[DogProfile] load existing dog error:', JSON.stringify(error));
      if (data) {
        setDogName(data.name ?? '');
        setBreed(data.breed ?? '');
        // Prefer the real birth date; otherwise open an old dog (age-only) in
        // "approximate" mode with the month+year derived from its numeric age.
        if (data.birth_date) {
          setBirthDate(data.birth_date);
          setBirthApprox(!!data.birth_date_approx);
        } else {
          const approxFromAge = approxDateFromAge(data.age);
          if (approxFromAge) {
            setBirthDate(approxFromAge);
            setBirthApprox(true);
          }
        }
        setWeight(data.weight ?? '');
        setGender((data.gender as Gender) ?? 'male');
        setNeutered(!!data.neutered);
        setSociability((data.sociability as 'friendly' | 'neutral' | 'reactive') ?? 'friendly');
        setTraits(sanitizeDogTraits(data.traits));
        setIcon(data.icon ?? DOG_ICONS[0]);
        if (data.photo_url) setPhotoUri(data.photo_url);
      }
      setLoadingDog(false);
    })();
  }, [dogId]);

  // ── Request media permission once on mount ─────────────────────────────────
  // Android: the system photo picker needs NO gallery permission (we block
  // READ_MEDIA_IMAGES/VIDEO for Google Play's photo & video policy), so we never
  // request it — pickPhoto goes straight to the picker below.
  // iOS: calling requestMediaLibraryPermissionsAsync() inside the press handler
  // can trigger a system dialog that visually "leaves" the screen. We request it
  // eagerly on mount so the dialog (if needed) appears once and is cached;
  // subsequent pickPhoto calls skip the dialog.
  const mediaPermGranted = useRef(false);
  useEffect(() => {
    if (Platform.OS === 'android') return;
    ImagePicker.requestMediaLibraryPermissionsAsync().then(({ status }) => {
      mediaPermGranted.current = status === 'granted';
    });
  }, []);

  // ── Pick photo ──────────────────────────────────────────────────────────────
  async function pickPhoto() {
    // iOS only: gate on the cached media permission. On Android the system photo
    // picker needs no permission, so we skip straight to launchImageLibraryAsync.
    if (Platform.OS !== 'android' && !mediaPermGranted.current) {
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      mediaPermGranted.current = status === 'granted';
      if (status !== 'granted') return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.8,
    });
    if (!result.canceled && result.assets[0]) {
      setPhotoUri(result.assets[0].uri);
      setPhotoMime(result.assets[0].mimeType ?? null);
      setPhotoChanged(true);
    }
  }

  // ── Save ───────────────────────────────────────────────────────────────────
  async function handleSave() {
    if (saving) return;
    // Apple 1.2: недопустимые слова не сохраняем. breed — это ключ породы из
    // списка или свободный текст «Другая» (его же проверяет BreedPickerModal).
    const bad = {
      name: containsProfanity(dogName),
      breed: containsProfanity(breed),
      weight: containsProfanity(weight),
    };
    if (bad.name || bad.breed || bad.weight) {
      setProfane(bad);
      const first = bad.name ? 'name' : bad.breed ? 'breed' : 'weight';
      const y = fieldY.current[first];
      if (y !== undefined) scrollRef.current?.scrollTo({ y: Math.max(0, y - 16), animated: true });
      return;
    }
    // Страховка Apple 1.2: без согласия с условиями профиль собаки не сохраняем.
    if (!(await ensureAccepted())) return;
    setSaving(true);
    // Declared out here so the catch can gate the dev-only error detail on it.
    let userId: string | undefined;
    try {
      const { data: { session } } = await supabase.auth.getSession();
      userId = session?.user?.id;

      // ── Validation (before any write) ──
      // owner_id and name are NOT NULL in the DB — don't fire a doomed INSERT.
      if (!userId) {
        // No session → nothing to own the record. Bail without hitting the DB.
        Alert.alert(t('common.save_error'));
        return;
      }
      const trimmedName = dogName.trim();
      if (!trimmedName) {
        // Ask nicely instead of failing on the NOT NULL constraint.
        Alert.alert(t('dogProfile.nameRequired'));
        return;
      }

      // ── Derive owner_name from profiles.display_name (first word only) ──
      let ownerFirstName: string | null = null;
      if (userId) {
        const { data: profileData } = await supabase
          .from('profiles')
          .select('display_name')
          .eq('id', userId)
          .maybeSingle();
        const displayName = profileData?.display_name?.trim();
        // Cap at the dogs.owner_name CHECK (≤50); first word is normally short,
        // but the source is external (OAuth), so guard the write.
        ownerFirstName = displayName ? displayName.split(/\s+/)[0].slice(0, 50) : null;
      }

      // ── Upload photo ──
      let photoUrl: string | null = null;
      let photoUploadErrorMsg: string | null = null;
      // Only upload when a fresh local image was picked this session. Skipping
      // leaves photo_url out of the payload below, so the existing photo stays.
      if (photoChanged && photoUri && userId) {
        // contentType ДОЛЖЕН попадать в allowed_mime_types бакета dog-photos
        // (image/jpeg|png|webp|heic|heif) — иначе Storage отклонит загрузку.
        // Раньше для .jpg слалось image/jpg (такого MIME нет); после введения
        // ограничения это бы ломало загрузку. Берём реальный тип из пикера
        // (asset.mimeType), с фолбэком на расширение URI.
        const MIME_BY_EXT: Record<string, string> = {
          jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
          webp: 'image/webp', heic: 'image/heic', heif: 'image/heif',
        };
        const EXT_BY_MIME: Record<string, string> = {
          'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
          'image/heic': 'heic', 'image/heif': 'heif',
        };
        const cleanUri = photoUri.split('?')[0]; // iOS URIs can carry ?token=...
        const ext      = (cleanUri.split('.').pop() ?? '').toLowerCase();
        const contentType =
          photoMime && EXT_BY_MIME[photoMime] ? photoMime : (MIME_BY_EXT[ext] ?? 'image/jpeg');
        const safeExt  = EXT_BY_MIME[contentType]; // расширение пути из итогового типа
        const path     = `${userId}/dog.${safeExt}`;

        const base64 = await FileSystem.readAsStringAsync(photoUri, {
          encoding: FileSystem.EncodingType.Base64,
        });
        const bytes = toByteArray(base64);
        // Upload an ArrayBuffer, not the Uint8Array — the RN Blob wrapper around
        // a typed array sent a broken/empty body (no photo ever landed in
        // storage, see git: the only file predates this code). Slice to the
        // view's exact window so a Uint8Array with a byteOffset/short length
        // can't drag extra bytes from the backing buffer into the upload.
        const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const { error: uploadError } = await supabase.storage
          .from('dog-photos')
          .upload(path, arrayBuffer, { upsert: true, contentType });

        if (uploadError) {
          console.warn('[DogProfile] photo upload error:', uploadError.message);
          photoUploadErrorMsg = uploadError.message;
        } else {
          const { data: urlData } = supabase.storage
            .from('dog-photos')
            .getPublicUrl(path);
          // Cache-bust: the path is stable (userId/dog.ext), so a replaced photo
          // keeps the same public URL — RN's Image cache and Supabase's CDN
          // (Cache-Control max-age) would otherwise keep serving the old file.
          // A fresh ?v= on every successful upload forces a re-fetch. The extra
          // query param is harmless everywhere the URL is shown (Profile/Dog
          // profile use it as-is; the extension parse above strips '?').
          photoUrl = `${urlData.publicUrl}?v=${Date.now()}`;
        }
      }

      // ── Dog record payload ──
      // owner_id / owner_name — только при создании: это «кто завёл собаку».
      // При правке их не шлём: собаку может править и совладелец, а создатель
      // от этого меняться не должен (сервер это тоже держит — dogs_guard_update).
      const payload = {
        name:       trimmedName,
        breed:      breed.trim() || null,
        birth_date:        birthDate,
        birth_date_approx: birthApprox,
        // Keep the legacy age column in sync (whole years) so builds that don't
        // know birth_date still show an age.
        age:        deriveLegacyAge(birthDate),
        weight:     weight.trim() || null,
        gender,
        neutered,
        sociability,
        traits,
        icon:       selectedIcon,
        // Only overwrite photo_url if a new photo was chosen this session
        ...(photoUrl !== null ? { photo_url: photoUrl } : {}),
      };

      if (dogId) {
        // Edit mode — update the specific row
        const { error } = await supabase
          .from('dogs')
          .update(payload)
          .eq('id', dogId);
        if (error) throw error;
      } else {
        // Create mode — insert a new dog
        const { error } = await supabase
          .from('dogs')
          .insert({ ...payload, owner_id: userId, owner_name: ownerFirstName });
        if (error) throw error;
        logEvent('dog_added');
      }
      // Dog saved fine; only the photo failed. Tell the user (don't block the
      // save) and surface the raw storage message — temporary, for diagnosing
      // why uploads never land in the dog-photos bucket.
      if (photoUploadErrorMsg) {
        Alert.alert(t('dogProfile.photoUploadFailed', { error: photoUploadErrorMsg }));
      }
      // Дата/кличка могли измениться — пересобрать «С днём рождения» (фоном).
      void syncBirthdayNotifications(t);
      navigation.goBack();
    } catch (e) {
      // Keep the screen open so the entered form data isn't lost. Always log the
      // real error; surface it in the Alert only for dev users (beta testers see
      // the generic message).
      console.error('[DogProfile] save error:', e);
      const detail = e instanceof Error ? e.message : String(e);
      Alert.alert(
        isDevUser(userId) ? `${t('common.save_error')}\n\n${detail}` : t('common.save_error'),
      );
    } finally {
      setSaving(false);
    }
  }

  if (loadingDog) {
    return (
      <View style={[styles.root, styles.loadingRoot]}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {/* ── Nav bar ── */}
      <View style={[styles.navbar, { paddingTop: insets.top + 8 }]}>
        <TouchableOpacity style={styles.navBtn} onPress={() => navigation.goBack()} activeOpacity={0.8}>
          <Text style={styles.navBtnTxt}>‹</Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingTop: 4, paddingBottom: 100 + insets.bottom },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* ── Header ── */}
        <View style={styles.header}>
          <Text style={styles.headerIcon}>🐾</Text>
          <Text style={styles.headerTitle}>{t('dogProfile.title')}</Text>
          <Text style={styles.headerSub}>{t('dogProfile.subtitle')}</Text>
        </View>

        {/* ── Dog photo ── */}
        <Text style={styles.sectionLabel}>{t('dogProfile.photoLabel')}</Text>
        <TouchableOpacity style={styles.photoCircle} onPress={pickPhoto} activeOpacity={0.8}>
          {photoUri ? (
            <Image source={{ uri: photoUri }} style={styles.photoImg} />
          ) : (
            <>
              <Text style={styles.photoPlaceholder}>{selectedIcon}</Text>
              <View style={styles.photoBadge}>
                <Text style={styles.photoBadgeTxt}>+</Text>
              </View>
            </>
          )}
          {photoUri && (
            <View style={styles.photoBadge}>
              <Pencil size={14} color={colors.white} />
            </View>
          )}
        </TouchableOpacity>

        {/* ── Dog icon (hidden when photo selected) ── */}
        {!photoUri && (
          <>
            <Text style={styles.sectionLabel}>{t('dogProfile.iconLabel')}</Text>
            <View style={styles.iconRow}>
              {DOG_ICONS.map((emoji) => (
                <TouchableOpacity
                  key={emoji}
                  style={[styles.iconBtn, emoji === selectedIcon && styles.iconBtnSelected]}
                  onPress={() => setIcon(emoji)}
                  activeOpacity={0.75}
                >
                  <Text style={styles.iconEmoji}>{emoji}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </>
        )}

        {/* ── Dog's name ── */}
        <Text style={styles.sectionLabel} onLayout={(e) => { fieldY.current.name = e.nativeEvent.layout.y; }}>
          {t('dogProfile.dogName')}
        </Text>
        <TextInput
          style={styles.input}
          placeholder={t('dogProfile.dogNamePlaceholder')}
          placeholderTextColor={colors.textSoft}
          value={dogName}
          onChangeText={(v) => { setDogName(v); setProfane((p) => ({ ...p, name: false })); }}
          maxLength={50}
        />
        {profane.name && <Text style={styles.fieldError}>{t('common.profanityError')}</Text>}

        {/* ── Breed (opens the searchable picker) ── */}
        <Text style={styles.sectionLabel} onLayout={(e) => { fieldY.current.breed = e.nativeEvent.layout.y; }}>
          {t('dogProfile.breed')}
        </Text>
        <TouchableOpacity
          style={styles.input}
          onPress={() => setBreedPickerOpen(true)}
          activeOpacity={0.7}
        >
          <Text style={breed ? styles.selectValue : styles.selectPlaceholder}>
            {resolveBreedLabel(breed, lang) ?? t('dogProfile.breedSelect')}
          </Text>
        </TouchableOpacity>
        {profane.breed && <Text style={styles.fieldError}>{t('common.profanityError')}</Text>}

        {/* ── Birth date (opens the JS date picker) ── */}
        <Text style={styles.sectionLabel}>{t('dogProfile.birthDate')}</Text>
        <TouchableOpacity
          style={styles.input}
          onPress={() => setBirthPickerOpen(true)}
          activeOpacity={0.7}
        >
          <Text style={birthDate ? styles.selectValue : styles.selectPlaceholder}>
            {formatBirthField(birthDate, birthApprox, lang) ?? t('dogProfile.birthDateSelect')}
          </Text>
        </TouchableOpacity>
        <Text style={styles.hint}>{t('dogProfile.birthDateHint')}</Text>

        {/* ── Weight ── */}
        <Text style={styles.sectionLabel} onLayout={(e) => { fieldY.current.weight = e.nativeEvent.layout.y; }}>
          {t('dogProfile.weight')}
        </Text>
        <TextInput
          style={styles.input}
          placeholder={t('dogProfile.weightPlaceholder')}
          placeholderTextColor={colors.textSoft}
          value={weight}
          onChangeText={(v) => { setWeight(v); setProfane((p) => ({ ...p, weight: false })); }}
          keyboardType="numeric"
        />
        {profane.weight && <Text style={styles.fieldError}>{t('common.profanityError')}</Text>}

        {/* ── Gender ── */}
        <Text style={styles.sectionLabel}>{t('dogProfile.gender')}</Text>
        <View style={styles.pillRow}>
          {(['male', 'female'] as Gender[]).map((g) => (
            <TouchableOpacity
              key={g}
              style={[styles.pill, gender === g && styles.pillSelected]}
              onPress={() => setGender(g)}
              activeOpacity={0.75}
            >
              <Text style={[styles.pillTxt, gender === g && styles.pillTxtSelected]}>
                {t(g === 'male' ? 'dogProfile.male' : 'dogProfile.female')}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* ── Neutered / Sterilized — label reacts to gender ── */}
        <Text style={styles.sectionLabel}>
          {gender === 'male' ? t('dogProfile.neutered') : t('dogProfile.sterilized')}
        </Text>
        <View style={styles.pillRow}>
          {([true, false] as const).map((val) => (
            <TouchableOpacity
              key={String(val)}
              style={[styles.pill, neutered === val && styles.pillSelected]}
              onPress={() => setNeutered(val)}
              activeOpacity={0.75}
            >
              <Text style={[styles.pillTxt, neutered === val && styles.pillTxtSelected]}>
                {t(val ? 'common.yes' : 'common.no')}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* ── Character / Sociability ── */}
        <Text style={styles.sectionLabel}>{t('dogProfile.character')}</Text>
        <View style={styles.pillRow}>
          {(['friendly', 'neutral', 'reactive'] as const).map((s) => (
            <TouchableOpacity
              key={s}
              style={[styles.pill, sociability === s && styles.pillSelected]}
              onPress={() => setSociability(s)}
              activeOpacity={0.75}
            >
              <Text
                style={[styles.pillTxt, sociability === s && styles.pillTxtSelected]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
              >
                {t(`dogProfile.sociability.${s}`)}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* ── Trait tags (multi-select, up to MAX_DOG_TRAITS) ── */}
        <Text style={styles.sectionLabel}>{t('dogProfile.traits')}</Text>
        <Text style={styles.traitsHint}>{t('dogProfile.traitsHint', { max: MAX_DOG_TRAITS })}</Text>
        <View style={styles.traitWrap}>
          {DOG_TRAITS.map((k) => {
            const selected = traits.includes(k);
            const full = !selected && traits.length >= MAX_DOG_TRAITS;
            return (
              <TouchableOpacity
                key={k}
                style={[styles.traitChip, selected && styles.pillSelected, full && styles.traitChipDimmed]}
                onPress={() => setTraits((cur) => toggleDogTrait(cur, k))}
                activeOpacity={0.75}
                disabled={full}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: selected, disabled: full }}
              >
                <Text style={[styles.traitChipTxt, selected && styles.pillTxtSelected]} numberOfLines={1}>
                  {t(`dogProfile.trait.${k}`)}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* ── Кто гуляет с собакой (совладельцы) — только у уже созданной ── */}
        {dogId && (
          <DogOwnersSection
            dogId={dogId}
            dogName={dogName.trim() || null}
            onInvite={() => setInviteOpen(true)}
            onLeft={() => navigation.goBack()}
            refreshKey={ownersRefresh}
          />
        )}
      </ScrollView>

      {/* ── Save button — pinned to bottom ── */}
      <View style={[styles.footer, { paddingBottom: insets.bottom + 12 }]}>
        <TouchableOpacity
          style={[styles.saveBtn, shadows.md, saving && styles.saveBtnDisabled]}
          onPress={handleSave}
          activeOpacity={0.85}
          disabled={saving}
        >
          {saving ? (
            <ActivityIndicator color={colors.white} />
          ) : (
            <Text style={styles.saveBtnTxt}>{t('dogProfile.save')}</Text>
          )}
        </TouchableOpacity>
      </View>

      <ShareDogSheet
        visible={inviteOpen}
        dogId={dogId}
        dogName={dogName.trim() || null}
        onClose={() => { setInviteOpen(false); setOwnersRefresh((n) => n + 1); }}
      />

      <BreedPickerModal
        visible={breedPickerOpen}
        value={breed || null}
        onChange={(v) => { setBreed(v); setProfane((p) => ({ ...p, breed: false })); }}
        onClose={() => setBreedPickerOpen(false)}
      />

      <BirthDatePickerModal
        visible={birthPickerOpen}
        value={birthDate}
        approx={birthApprox}
        onChange={(date, approx) => { setBirthDate(date); setBirthApprox(approx); }}
        onClear={() => { setBirthDate(null); setBirthApprox(false); }}
        onClose={() => setBirthPickerOpen(false)}
      />
    </KeyboardAvoidingView>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────
const makeStyles = (ty: ReturnType<typeof useTypography>) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.white },
  loadingRoot: { alignItems: 'center', justifyContent: 'center' },

  // Nav bar
  navbar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingBottom: 8,
    backgroundColor: colors.white,
  },
  navBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  navBtnTxt: { fontSize: 26, fontFamily: ty.font.body, color: colors.ink, lineHeight: 30, marginTop: -2 },

  scroll: { flex: 1 },
  scrollContent: {
    paddingHorizontal: 20,
    gap: 10,
  },

  // Header
  header: {
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },
  headerIcon: { fontSize: 40 },
  headerTitle: {
    fontSize: 22,
    fontFamily: ty.font.display,
    color: colors.ink,
    letterSpacing: -0.5,
    textAlign: 'center',
  },
  headerSub: {
    fontSize: 14,
    fontFamily: ty.font.bodyBold,
    color: colors.textMuted,
    textAlign: 'center',
  },

  // Section labels
  sectionLabel: {
    fontSize: 11,
    fontFamily: ty.font.heading,
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginTop: 6,
  },

  // Photo circle
  photoCircle: {
    alignSelf: 'center',
    width: 100,
    height: 100,
    borderRadius: 50,
    backgroundColor: '#e8f0e6',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.primaryMid,
    ...shadows.sm,
  },
  photoImg: {
    width: 100,
    height: 100,
    borderRadius: 50,
  },
  photoPlaceholder: { fontSize: 44 },
  photoBadge: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoBadgeTxt: {
    fontSize: 14,
    color: colors.white,
    fontFamily: ty.font.heading,
    lineHeight: 16,
  },

  // Icon row
  iconRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  iconBtn: {
    width: 44,
    height: 44,
    borderRadius: radii.sm,
    backgroundColor: colors.card,
    borderWidth: 1.5,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnSelected: {
    borderColor: colors.primary,
    backgroundColor: colors.primaryLight,
  },
  iconEmoji: { fontSize: 22 },

  // Text inputs
  input: {
    backgroundColor: colors.card,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    fontFamily: ty.font.body,
    color: colors.ink,
    ...shadows.sm,
  },
  // Breed select row reuses `input`; these style the text inside it.
  selectValue: {
    fontSize: 15,
    fontFamily: ty.font.body,
    color: colors.ink,
  },
  selectPlaceholder: {
    fontSize: 15,
    fontFamily: ty.font.body,
    color: colors.textSoft,
  },

  // Hint under the birth-date field
  hint: {
    fontSize: 12,
    fontFamily: ty.font.body,
    color: colors.textMuted,
    marginTop: 4,
  },

  // Ошибка под полем (фильтр недопустимых слов)
  fieldError: {
    fontSize: 12,
    fontFamily: ty.font.body,
    color: colors.danger,
    marginTop: 4,
  },

  // Gender pills
  pillRow: {
    flexDirection: 'row',
    gap: 10,
  },
  pill: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: radii.full,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.card,
    alignItems: 'center',
    ...shadows.sm,
  },
  pillSelected: {
    borderColor: colors.primary,
    backgroundColor: colors.primaryLight,
  },
  pillTxt: {
    fontSize: 14,
    fontFamily: ty.font.bodyBold,
    color: colors.textMuted,
  },
  pillTxtSelected: { color: colors.primary },

  // Trait tags
  traitsHint: {
    fontSize: 12,
    fontFamily: ty.font.body,
    color: colors.textMuted,
    marginTop: -6,
  },
  traitWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  traitChip: {
    paddingVertical: 9,
    paddingHorizontal: 14,
    borderRadius: radii.full,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  traitChipDimmed: { opacity: 0.45 },
  traitChipTxt: {
    fontSize: 13,
    fontFamily: ty.font.bodyBold,
    color: colors.textMuted,
  },

  // Footer
  footer: {
    paddingHorizontal: 20,
    paddingTop: 10,
    backgroundColor: colors.white,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  saveBtn: {
    backgroundColor: colors.primary,
    borderRadius: radii.lg,
    paddingVertical: 16,
    alignItems: 'center',
  },
  saveBtnDisabled: { opacity: 0.6 },
  saveBtnTxt: {
    fontSize: 17,
    fontFamily: ty.font.heading,
    color: colors.white,
    letterSpacing: -0.3,
  },
});
