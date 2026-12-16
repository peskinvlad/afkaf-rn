import React, { useCallback, useMemo, useState } from 'react';
import { Alert, StyleSheet, Text, TouchableOpacity } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { ChevronDown } from 'lucide-react-native';
import { useApp } from '../hooks/useApp';
import { supabase } from '../lib/supabase';
import { loadWalkDogs, saveWalkDog, type WalkDog } from '../lib/dogSharing';
import { colors, radii, spacing } from '../theme/tokens';
import { useTypography } from '../theme/fonts';

// «С кем иду гулять» — чип над слайдером старта. Виден только тем, у кого
// собак больше одной (своя + общая, или две своих). Выбор запоминается и
// читается экраном прогулки (lib/dogSharing → loadWalkDogs): от него зависит,
// на какую собаку запишется прогулка и кому из совладельцев уйдёт пуш.

export function WalkDogChip() {
  const { t, rtl } = useApp();
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);
  const [dogs, setDogs] = useState<WalkDog[]>([]);
  const [current, setCurrent] = useState<WalkDog | null>(null);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      (async () => {
        const { data: { session } } = await supabase.auth.getSession();
        const uid = session?.user?.id;
        if (!uid) return;
        const res = await loadWalkDogs(uid);
        if (cancelled) return;
        setDogs(res.dogs);
        setCurrent(res.current);
      })();
      return () => { cancelled = true; };
    }, []),
  );

  if (dogs.length < 2 || !current) return null;

  function pick() {
    Alert.alert(
      t('walkDog.title'),
      undefined,
      [
        ...dogs.map((d) => ({
          text: `${d.icon ?? '🐕'} ${d.name ?? t('profile.dog.unnamed')}`,
          onPress: () => {
            setCurrent(d);
            saveWalkDog(d.id);
          },
        })),
        { text: t('common.cancel'), style: 'cancel' as const },
      ],
    );
  }

  return (
    <TouchableOpacity
      style={[styles.chip, rtl && styles.rowReverse]}
      onPress={pick}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityLabel={t('walkDog.title')}
    >
      <Text style={styles.txt} numberOfLines={1}>
        {t('walkDog.chip', { dog: `${current.icon ?? '🐕'} ${current.name ?? t('profile.dog.unnamed')}` })}
      </Text>
      <ChevronDown size={16} color={colors.textMuted} />
    </TouchableOpacity>
  );
}

const makeStyles = (ty: ReturnType<typeof useTypography>) => StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    gap: spacing.xs,
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.full,
    backgroundColor: colors.primaryTint,
    marginBottom: spacing.sm,
  },
  rowReverse: { flexDirection: 'row-reverse' },
  txt: { ...ty.variants.sm, fontFamily: ty.font.bodyBold, color: colors.primaryDeep, maxWidth: 240 },
});
