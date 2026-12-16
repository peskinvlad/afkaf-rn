import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import QRCode from 'react-native-qrcode-svg';
import * as Clipboard from 'expo-clipboard';
import { Check, X } from 'lucide-react-native';
import { useApp } from '../hooks/useApp';
import { createDogInvite, dogInviteLink } from '../lib/dogSharing';
import { logEvent } from '../lib/analytics';
import { colors, radii, shadows, spacing } from '../theme/tokens';
import { useTypography } from '../theme/fonts';

// Приглашение совладельца собаки: QR + ссылка afkaf://join-dog/CODE.
// Код одноразовый, живёт 7 дней, создаётся при каждом открытии шторки
// (сервер: create_dog_invite, только создатель собаки).

interface Props {
  visible: boolean;
  dogId: string | null;
  dogName: string | null;
  onClose: () => void;
}

type State = 'loading' | 'ready' | 'error' | 'full';

export function ShareDogSheet({ visible, dogId, dogName, onClose }: Props) {
  const insets = useSafeAreaInsets();
  const { t, rtl } = useApp();
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);
  const translateY = useRef(new Animated.Value(300)).current;
  const [state, setState] = useState<State>('loading');
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    Animated.spring(translateY, {
      toValue: visible ? 0 : 300,
      useNativeDriver: true,
      bounciness: 0,
      speed: 16,
    }).start();
  }, [visible, translateY]);

  useEffect(() => {
    if (!visible || !dogId) return;
    let cancelled = false;
    setState('loading');
    setLink(null);
    setCopied(false);
    createDogInvite(dogId).then(({ code, error }) => {
      if (cancelled) return;
      if (code) {
        setLink(dogInviteLink(code));
        setState('ready');
        logEvent('dog_invite_created');
      } else {
        // PT409 dog_full — у собаки уже максимум владельцев.
        setState(error?.code === 'PT409' ? 'full' : 'error');
      }
    });
    return () => { cancelled = true; };
  }, [visible, dogId]);

  async function handleCopy() {
    if (!link) return;
    await Clipboard.setStringAsync(link);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  async function handleShare() {
    if (!link) return;
    try {
      await Share.share({
        message: t('dogShare.message', { dog: dogName ?? t('profile.dog.unnamed'), link }),
      });
    } catch (e) {
      console.warn('[ShareDogSheet] share error:', e);
    }
  }

  if (!visible) return null;

  return (
    <View style={styles.overlay} pointerEvents="box-none">
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={styles.backdrop} />
      </TouchableWithoutFeedback>

      <Animated.View
        style={[styles.sheet, { paddingBottom: insets.bottom + spacing.lg, transform: [{ translateY }] }]}
      >
        <View style={[styles.header, rtl && styles.rowReverse]}>
          <Text style={styles.title} numberOfLines={2}>
            {t('dogShare.title', { dog: dogName ?? t('profile.dog.unnamed') })}
          </Text>
          <TouchableOpacity onPress={onClose} style={styles.closeBtn} activeOpacity={0.8} hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }} accessibilityRole="button" accessibilityLabel={t('common.close')}>
            <X size={16} color={colors.textMuted} />
          </TouchableOpacity>
        </View>

        {state === 'loading' && (
          <ActivityIndicator size="large" color={colors.primary} style={styles.loading} />
        )}

        {(state === 'error' || state === 'full') && (
          <Text style={styles.note}>
            {t(state === 'full' ? 'dogShare.full' : 'dogShare.error')}
          </Text>
        )}

        {state === 'ready' && link && (
          <>
            <Text style={styles.note}>{t('dogShare.hint')}</Text>
            <View style={styles.qrWrap}>
              <QRCode value={link} size={200} color={colors.primaryDark} backgroundColor={colors.white} />
            </View>

            <TouchableOpacity style={styles.shareBtn} onPress={handleShare} activeOpacity={0.8}>
              <Text style={styles.shareBtnTxt}>{t('dogShare.send')}</Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.copyBtn} onPress={handleCopy} activeOpacity={0.8}>
              {copied && <Check size={16} color={colors.primaryDark} />}
              <Text style={styles.copyBtnTxt}>{t(copied ? 'dogShare.copied' : 'dogShare.copy')}</Text>
            </TouchableOpacity>
          </>
        )}
      </Animated.View>
    </View>
  );
}

const makeStyles = (ty: ReturnType<typeof useTypography>) => StyleSheet.create({
  // Явные края вместо absoluteFillObject: его нет в новых версиях React Native.
  overlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 30, justifyContent: 'flex-end' },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    padding: spacing.xl,
    gap: spacing.lg,
    alignItems: 'center',
    ...shadows.lg,
  },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: spacing.md },
  rowReverse: { flexDirection: 'row-reverse' },
  title: { ...ty.variants.h2, color: colors.ink, flex: 1 },
  closeBtn: {
    width: 32, height: 32, borderRadius: 16,
    backgroundColor: colors.surface,
    alignItems: 'center', justifyContent: 'center',
  },
  loading: { paddingVertical: spacing.xxxl },
  note: { ...ty.variants.body, color: colors.textSecondary, textAlign: 'center' },
  qrWrap: { padding: spacing.lg, backgroundColor: colors.white, borderRadius: radii.lg },

  shareBtn: {
    width: '100%',
    alignItems: 'center',
    paddingVertical: spacing.md,
    borderRadius: radii.full,
    backgroundColor: colors.primaryDark,
  },
  shareBtnTxt: { ...ty.variants.body, fontFamily: ty.font.heading, color: colors.white },
  copyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    width: '100%',
    paddingVertical: spacing.md,
    borderRadius: radii.full,
    borderWidth: 1,
    borderColor: colors.border,
  },
  copyBtnTxt: { ...ty.variants.body, fontFamily: ty.font.bodyBold, color: colors.textSecondary },
});
