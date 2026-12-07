import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { colors, radii } from '../theme/tokens';
import { useTypography } from '../theme/fonts';

interface Props {
  // Момент, когда пуш уйдёт друзьям (старт прогулки + минута).
  endsAtMs: number;
  t: (key: string) => string;
  rtl: boolean;
  // Минута прошла, человек не возражал.
  onTimeout: () => void;
  // «Не сообщать» — на эту прогулку пуш друзьям не уходит.
  onCancel: () => void;
}

const CANCELLED_NOTE_MS = 2500;

// Строка в нижней панели прогулки: «Через минуту друзья узнают о прогулке» +
// «Не сообщать». Ничего не блокирует — прогулка уже идёт. Полоска снизу тает
// ровно столько, сколько осталось на раздумье: она и есть «минута».
export function WalkAnnounceBanner({ endsAtMs, t, rtl, onTimeout, onCancel }: Props) {
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);
  const [phase, setPhase] = useState<'counting' | 'cancelled' | 'gone'>('counting');
  const left = useRef(new Animated.Value(1)).current;
  const totalMs = useRef(Math.max(0, endsAtMs - Date.now())).current;

  useEffect(() => {
    if (phase !== 'counting') return;
    const anim = Animated.timing(left, {
      toValue: 0,
      duration: totalMs,
      easing: Easing.linear,
      useNativeDriver: true,
    });
    anim.start();
    const id = setTimeout(() => {
      setPhase('gone');
      onTimeout();
    }, totalMs);
    return () => {
      anim.stop();
      clearTimeout(id);
    };
  }, [phase]);

  useEffect(() => {
    if (phase !== 'cancelled') return;
    const id = setTimeout(() => setPhase('gone'), CANCELLED_NOTE_MS);
    return () => clearTimeout(id);
  }, [phase]);

  function cancel() {
    setPhase('cancelled');
    onCancel();
  }

  if (phase === 'gone') return null;

  if (phase === 'cancelled') {
    return (
      <View style={[styles.row, styles.rowQuiet]} accessibilityLiveRegion="polite">
        <Text style={[styles.text, styles.textQuiet]}>{t('walk.announce.cancelled')}</Text>
      </View>
    );
  }

  return (
    <View style={styles.row}>
      <View style={[styles.content, rtl && styles.rowReverse]}>
        <Text style={[styles.text, rtl && styles.textRtl]}>{t('walk.announce.text')}</Text>
        <TouchableOpacity
          style={styles.btn}
          onPress={cancel}
          activeOpacity={0.8}
          hitSlop={{ top: 10, right: 8, bottom: 10, left: 8 }}
          accessibilityRole="button"
        >
          <Text style={styles.btnTxt} numberOfLines={1}>{t('walk.announce.cancel')}</Text>
        </TouchableOpacity>
      </View>
      {/* Сколько осталось: полоска сжимается к началу строки за оставшееся время. */}
      <View style={styles.track}>
        <Animated.View
          style={[
            styles.bar,
            rtl ? styles.barRtl : styles.barLtr,
            { transform: [{ scaleX: left }] },
          ]}
        />
      </View>
    </View>
  );
}

const makeStyles = (ty: ReturnType<typeof useTypography>) => StyleSheet.create({
  row: {
    marginHorizontal: 16,
    marginTop: 4,
    marginBottom: 8,
    borderRadius: radii.lg,
    backgroundColor: colors.primaryLight,
    overflow: 'hidden',
  },
  rowQuiet: { backgroundColor: colors.surface, paddingVertical: 12, paddingHorizontal: 14 },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  rowReverse: { flexDirection: 'row-reverse' },
  text: {
    flex: 1,
    fontFamily: ty.font.bodyBold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.primaryDeep,
  },
  textRtl: { textAlign: 'right', writingDirection: 'rtl' },
  textQuiet: { flex: 0, color: colors.textSecondary, textAlign: 'center' },
  btn: {
    minHeight: 34,
    paddingHorizontal: 14,
    borderRadius: radii.full,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnTxt: { fontFamily: ty.font.heading, fontSize: 13, color: colors.primaryDark },
  track: { height: 3, backgroundColor: colors.primaryMid },
  bar: { height: 3, width: '100%', backgroundColor: colors.primary },
  // scaleX сжимает от центра — якорим край, откуда «утекает» время.
  barLtr: { transformOrigin: 'left' },
  barRtl: { transformOrigin: 'right' },
});
