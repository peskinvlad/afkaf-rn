import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Image,
  StyleSheet,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
} from 'react-native';
import { initialWindowMetrics } from 'react-native-safe-area-context';
import { Check } from 'lucide-react-native';
import { useApp } from '../hooks/useApp';
import { supabase } from '../lib/supabase';
import { fetchMyDogs } from '../lib/myDogs';
import {
  acceptDogInvite,
  getDogInvite,
  getMyDogsStats,
  sameDogName,
  type DogInvitePreview,
} from '../lib/dogSharing';
import { logEvent } from '../lib/analytics';
import { navigationRef } from '../lib/navigationRef';
import { colors, radii, shadows, spacing } from '../theme/tokens';
import { useTypography } from '../theme/fonts';

// Принятие приглашения в совладельцы собаки (afkaf://join-dog/CODE).
//
// Если у меня уже есть своя карточка той же собаки (то же имя, я её создал и я
// в ней один) — предлагаем объединить: прогулки переходят к общей собаке, моя
// карточка удаляется. Какая карточка остаётся (имя, порода, фото) — выбирает
// человек. Объединение необратимо, поэтому это отдельный явный шаг с цифрой.

interface Props {
  visible: boolean;
  code: string | null;
  onClose: () => void;
}

interface MyDog {
  id: string;
  name: string | null;
  breed: string | null;
  icon: string | null;
  photo_url: string | null;
  owner_id: string;
}

type Step = 'loading' | 'guest' | 'gone' | 'member' | 'invite' | 'merge' | 'done' | 'error';

export function JoinDogSheet({ visible, code, onClose }: Props) {
  // Лист висит в RootNavigator ВЫШЕ NavigationContainer, корневого
  // SafeAreaProvider нет — useSafeAreaInsets() тут падает («No safe area value
  // available»). Как в Toast/TermsConsentScreen: статический снимок с запуска.
  const insets = initialWindowMetrics?.insets ?? { top: 0, bottom: 0, left: 0, right: 0 };
  const { t, rtl } = useApp();
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);
  const translateY = useRef(new Animated.Value(300)).current;

  const [step, setStep] = useState<Step>('loading');
  const [invite, setInvite] = useState<DogInvitePreview | null>(null);
  const [twin, setTwin] = useState<MyDog | null>(null);     // моя карточка той же собаки
  const [twinWalks, setTwinWalks] = useState(0);
  const [keepMine, setKeepMine] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Animated.spring(translateY, {
      toValue: visible ? 0 : 300,
      useNativeDriver: true,
      bounciness: 0,
      speed: 16,
    }).start();
  }, [visible, translateY]);

  useEffect(() => {
    if (!visible || !code) return;
    let cancelled = false;
    setStep('loading');
    setInvite(null);
    setTwin(null);
    setTwinWalks(0);
    setKeepMine(false);
    setBusy(false);

    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        if (!cancelled) setStep('guest');
        return;
      }
      const preview = await getDogInvite(code);
      if (cancelled) return;
      setInvite(preview);
      if (preview.status !== 'ok' || !preview.dog) {
        setStep(preview.status === 'member' ? 'member' : 'gone');
        return;
      }

      // Ищем у себя карточку той же собаки: то же имя, я создатель, я в ней один.
      const [{ data: mine }, stats] = await Promise.all([
        fetchMyDogs<MyDog>(user.id, 'id, name, breed, icon, photo_url, owner_id'),
        getMyDogsStats(),
      ]);
      if (cancelled) return;
      const candidate = (mine ?? []).find((d) =>
        d.owner_id === user.id &&
        sameDogName(d.name, preview.dog!.name) &&
        (stats.find((s) => s.dog_id === d.id)?.members ?? 1) === 1,
      ) ?? null;
      setTwin(candidate);
      setTwinWalks(candidate ? stats.find((s) => s.dog_id === candidate.id)?.walks ?? 0 : 0);
      setStep('invite');
    })();

    return () => { cancelled = true; };
  }, [visible, code]);

  async function accept(mergeDogId: string | null) {
    if (!code || busy) return;
    setBusy(true);
    const { dogId, error } = await acceptDogInvite(code, mergeDogId, mergeDogId ? keepMine : false);
    setBusy(false);
    if (error || !dogId) {
      console.warn('[JoinDogSheet] accept error:', error?.message);
      // PT404 — приглашение успели использовать или оно истекло.
      setStep(error?.code === 'PT404' ? 'gone' : 'error');
      return;
    }
    logEvent('dog_invite_accepted', { merged: !!mergeDogId });
    setStep('done');
    setTimeout(onClose, 1600);
  }

  function handleGuestCreateAccount() {
    onClose();
    if (navigationRef.isReady()) {
      navigationRef.navigate('Register' as never);
    }
  }

  if (!visible) return null;

  const dog = invite?.dog ?? null;
  const dogName = dog?.name ?? t('profile.dog.unnamed');
  const inviter = invite?.inviter_name ?? null;
  const closable = step !== 'done' && !busy;

  return (
    <View style={styles.overlay} pointerEvents="box-none">
      <TouchableWithoutFeedback onPress={closable ? onClose : undefined}>
        <View style={styles.backdrop} />
      </TouchableWithoutFeedback>

      <Animated.View
        style={[styles.sheet, { paddingBottom: insets.bottom + spacing.lg, transform: [{ translateY }] }]}
      >
        {step === 'loading' && (
          <ActivityIndicator size="large" color={colors.primary} style={styles.loading} />
        )}

        {step === 'guest' && (
          <>
            <Text style={styles.title}>{t('dogJoin.guest.title')}</Text>
            <Text style={styles.body}>{t('dogJoin.guest.body')}</Text>
            <PrimaryButton label={t('friends.guestInvite.cta')} onPress={handleGuestCreateAccount} styles={styles} />
            <QuietButton label={t('common.close')} onPress={onClose} styles={styles} />
          </>
        )}

        {(step === 'gone' || step === 'member' || step === 'error') && (
          <>
            <Text style={styles.title}>
              {t(step === 'member' ? 'dogJoin.member.title' : step === 'gone' ? 'dogJoin.gone.title' : 'dogJoin.error.title')}
            </Text>
            <Text style={styles.body}>
              {t(step === 'member' ? 'dogJoin.member.body' : step === 'gone' ? 'dogJoin.gone.body' : 'dogJoin.error.body')}
            </Text>
            <QuietButton label={t('common.close')} onPress={onClose} styles={styles} />
          </>
        )}

        {step === 'invite' && dog && (
          <>
            <View style={[styles.dogRow, rtl && styles.rowReverse]}>
              <DogAvatar photoUrl={dog.photo_url} icon={dog.icon} styles={styles} />
              <View style={styles.dogInfo}>
                <Text style={styles.title} numberOfLines={1}>{dogName}</Text>
                <Text style={styles.sub} numberOfLines={2}>
                  {inviter ? t('dogJoin.invitedBy', { name: inviter }) : t('dogJoin.invited')}
                </Text>
              </View>
            </View>

            <Text style={styles.body}>{t('dogJoin.what')}</Text>

            {twin ? (
              <>
                <View style={styles.twinNote}>
                  <Text style={styles.twinNoteTxt}>{t('dogJoin.twin.question', { dog: twin.name ?? dogName })}</Text>
                </View>
                <PrimaryButton label={t('dogJoin.twin.yes')} onPress={() => setStep('merge')} styles={styles} disabled={busy} />
                <OutlineButton label={t('dogJoin.twin.no')} onPress={() => accept(null)} styles={styles} disabled={busy} />
              </>
            ) : (
              <PrimaryButton label={t('dogJoin.accept')} onPress={() => accept(null)} styles={styles} disabled={busy} />
            )}
            <QuietButton label={t('friends.cancel')} onPress={onClose} styles={styles} disabled={busy} />
          </>
        )}

        {step === 'merge' && dog && twin && (
          <>
            <Text style={styles.title}>{t('dogJoin.merge.title')}</Text>
            <Text style={styles.body}>{t('dogJoin.merge.pick')}</Text>

            <View style={[styles.pickRow, rtl && styles.rowReverse]}>
              <PickCard
                selected={!keepMine}
                onPress={() => setKeepMine(false)}
                label={inviter ? t('dogJoin.merge.theirs', { name: inviter }) : t('dogJoin.merge.theirsAnon')}
                name={dog.name ?? dogName}
                breed={dog.breed}
                photoUrl={dog.photo_url}
                icon={dog.icon}
                styles={styles}
              />
              <PickCard
                selected={keepMine}
                onPress={() => setKeepMine(true)}
                label={t('dogJoin.merge.mine')}
                name={twin.name ?? dogName}
                breed={twin.breed}
                photoUrl={twin.photo_url}
                icon={twin.icon}
                styles={styles}
              />
            </View>

            <Text style={styles.warn}>{t('dogJoin.merge.warn', { n: twinWalks })}</Text>

            <PrimaryButton label={t('dogJoin.merge.confirm')} onPress={() => accept(twin.id)} styles={styles} disabled={busy} />
            <QuietButton label={t('common.back')} onPress={() => setStep('invite')} styles={styles} disabled={busy} />
          </>
        )}

        {step === 'done' && (
          <View style={styles.done}>
            <View style={styles.doneMark}><Check size={28} color={colors.white} /></View>
            <Text style={styles.title}>{t('dogJoin.done', { dog: dogName })}</Text>
          </View>
        )}
      </Animated.View>
    </View>
  );
}

type S = ReturnType<typeof makeStyles>;

function DogAvatar({ photoUrl, icon, styles, small }: { photoUrl: string | null; icon: string | null; styles: S; small?: boolean }) {
  const size = small ? 48 : 64;
  return (
    <View style={[styles.avatarWrap, { width: size, height: size, borderRadius: size / 2 }]}>
      {photoUrl
        ? <Image source={{ uri: photoUrl }} style={{ width: size, height: size, borderRadius: size / 2 }} />
        : <Text style={small ? styles.avatarEmojiSm : styles.avatarEmoji}>{icon ?? '🐕'}</Text>}
    </View>
  );
}

function PickCard({ selected, onPress, label, name, breed, photoUrl, icon, styles }: {
  selected: boolean; onPress: () => void; label: string; name: string; breed: string | null;
  photoUrl: string | null; icon: string | null; styles: S;
}) {
  return (
    <TouchableOpacity
      style={[styles.pickCard, selected && styles.pickCardOn]}
      onPress={onPress}
      activeOpacity={0.85}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
    >
      <Text style={[styles.pickLabel, selected && styles.pickLabelOn]} numberOfLines={2}>{label}</Text>
      <DogAvatar photoUrl={photoUrl} icon={icon} styles={styles} small />
      <Text style={styles.pickName} numberOfLines={1}>{name}</Text>
      <Text style={styles.pickBreed} numberOfLines={1}>{breed ?? ' '}</Text>
      <View style={[styles.pickDot, selected && styles.pickDotOn]}>
        {selected && <Check size={12} color={colors.white} />}
      </View>
    </TouchableOpacity>
  );
}

function PrimaryButton({ label, onPress, styles, disabled }: { label: string; onPress: () => void; styles: S; disabled?: boolean }) {
  return (
    <TouchableOpacity style={[styles.primaryBtn, disabled && styles.btnDisabled]} onPress={onPress} disabled={disabled} activeOpacity={0.8}>
      <Text style={styles.primaryBtnTxt}>{label}</Text>
    </TouchableOpacity>
  );
}
function OutlineButton({ label, onPress, styles, disabled }: { label: string; onPress: () => void; styles: S; disabled?: boolean }) {
  return (
    <TouchableOpacity style={[styles.outlineBtn, disabled && styles.btnDisabled]} onPress={onPress} disabled={disabled} activeOpacity={0.8}>
      <Text style={styles.outlineBtnTxt}>{label}</Text>
    </TouchableOpacity>
  );
}
function QuietButton({ label, onPress, styles, disabled }: { label: string; onPress: () => void; styles: S; disabled?: boolean }) {
  return (
    <TouchableOpacity style={styles.quietBtn} onPress={onPress} disabled={disabled} activeOpacity={0.7}>
      <Text style={styles.quietBtnTxt}>{label}</Text>
    </TouchableOpacity>
  );
}

const makeStyles = (ty: ReturnType<typeof useTypography>) => StyleSheet.create({
  overlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 31, justifyContent: 'flex-end' },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    padding: spacing.xl,
    gap: spacing.lg,
    ...shadows.lg,
  },
  loading: { paddingVertical: spacing.xxxl },
  rowReverse: { flexDirection: 'row-reverse' },

  title: { ...ty.variants.h2, color: colors.ink },
  sub: { ...ty.variants.sm, color: colors.textMuted },
  body: { ...ty.variants.body, color: colors.textSecondary },
  warn: { ...ty.variants.sm, color: colors.caution },

  dogRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  dogInfo: { flex: 1, gap: 2 },
  avatarWrap: { backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  avatarEmoji: { fontSize: 30 },
  avatarEmojiSm: { fontSize: 22 },

  twinNote: { backgroundColor: colors.primaryTint, borderRadius: radii.lg, padding: spacing.md },
  twinNoteTxt: { ...ty.variants.body, fontFamily: ty.font.bodyBold, color: colors.primaryDeep },

  pickRow: { flexDirection: 'row', gap: spacing.md },
  pickCard: {
    flex: 1,
    alignItems: 'center',
    gap: spacing.xs,
    padding: spacing.md,
    borderRadius: radii.lg,
    borderWidth: 1.5,
    borderColor: colors.borderStrong,
    backgroundColor: colors.card,
  },
  pickCardOn: { borderColor: colors.primaryDark, backgroundColor: colors.primaryTint },
  pickLabel: { ...ty.variants.xs, color: colors.textMuted, textAlign: 'center', minHeight: 32 },
  pickLabelOn: { color: colors.primaryDeep },
  pickName: { ...ty.variants.body, fontFamily: ty.font.bodyBold, color: colors.ink },
  pickBreed: { ...ty.variants.xs, color: colors.textMuted },
  pickDot: {
    width: 22, height: 22, borderRadius: 11, marginTop: spacing.xs,
    borderWidth: 1.5, borderColor: colors.borderStrong,
    alignItems: 'center', justifyContent: 'center',
  },
  pickDotOn: { backgroundColor: colors.primaryDark, borderColor: colors.primaryDark },

  primaryBtn: { alignItems: 'center', paddingVertical: spacing.md, borderRadius: radii.full, backgroundColor: colors.primaryDark },
  primaryBtnTxt: { ...ty.variants.body, fontFamily: ty.font.heading, color: colors.white },
  outlineBtn: { alignItems: 'center', paddingVertical: spacing.md, borderRadius: radii.full, borderWidth: 1, borderColor: colors.borderStrong },
  outlineBtnTxt: { ...ty.variants.body, fontFamily: ty.font.bodyBold, color: colors.textSecondary },
  quietBtn: { alignItems: 'center', paddingVertical: spacing.sm },
  quietBtnTxt: { ...ty.variants.body, fontFamily: ty.font.bodyBold, color: colors.textMuted },
  btnDisabled: { opacity: 0.5 },

  done: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xl },
  doneMark: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.primaryDark, alignItems: 'center', justifyContent: 'center' },
});
