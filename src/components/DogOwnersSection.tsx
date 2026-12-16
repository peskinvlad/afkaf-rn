import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { UserPlus } from 'lucide-react-native';
import { useApp } from '../hooks/useApp';
import { getDogMembers, leaveDog, removeDogMember, type DogMember } from '../lib/dogSharing';
import { colors, radii, spacing } from '../theme/tokens';
import { useTypography } from '../theme/fonts';

// «Кто гуляет с собакой» — блок на экране карточки собаки (только при правке).
// Создатель: видит всех, приглашает и может убрать совладельца.
// Совладелец: видит всех и может выйти сам. Правила держит сервер
// (create_dog_invite / remove_dog_member / leave_dog) — здесь только кнопки.

interface Props {
  dogId: string;
  dogName: string | null;
  onInvite: () => void;
  /** Я вышел из совладельцев — карточка мне больше не доступна. */
  onLeft: () => void;
  /** Меняется, когда список мог измениться (закрылась шторка приглашения). */
  refreshKey?: number;
}

export function DogOwnersSection({ dogId, dogName, onInvite, onLeft, refreshKey }: Props) {
  const { t, rtl } = useApp();
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);
  const [members, setMembers] = useState<DogMember[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setMembers(await getDogMembers(dogId));
  }, [dogId]);

  useEffect(() => { load(); }, [load, refreshKey]);

  if (members === null || members.length === 0) return null;

  const iAmCreator = members.some((m) => m.is_me && m.is_creator);
  const dog = dogName ?? t('profile.dog.unnamed');

  function confirmRemove(m: DogMember) {
    const name = m.name ?? t('profile.anonymous');
    Alert.alert(
      t('dogOwners.remove.title', { name }),
      t('dogOwners.remove.body', { name, dog }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('dogOwners.remove.confirm'),
          style: 'destructive',
          onPress: async () => {
            setBusyId(m.user_id);
            const error = await removeDogMember(dogId, m.user_id);
            setBusyId(null);
            if (error) Alert.alert(t('dogOwners.error'));
            else load();
          },
        },
      ],
    );
  }

  function confirmLeave() {
    Alert.alert(
      t('dogOwners.leave.title', { dog }),
      t('dogOwners.leave.body', { dog }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('dogOwners.leave.confirm'),
          style: 'destructive',
          onPress: async () => {
            setBusyId('me');
            const error = await leaveDog(dogId);
            setBusyId(null);
            if (error) Alert.alert(t('dogOwners.error'));
            else onLeft();
          },
        },
      ],
    );
  }

  return (
    <View style={styles.wrap}>
      <Text style={styles.sectionLabel}>{t('dogOwners.title')}</Text>

      <View style={styles.list}>
        {members.map((m) => {
          const name = m.name ?? t('profile.anonymous');
          const role = m.is_me
            ? t(m.is_creator ? 'dogOwners.youCreator' : 'dogOwners.you')
            : m.is_creator ? t('dogOwners.creator') : null;
          return (
            <View key={m.user_id} style={[styles.row, rtl && styles.rowReverse]}>
              <View style={styles.initial}>
                <Text style={styles.initialTxt}>{name.trim().charAt(0).toUpperCase() || '?'}</Text>
              </View>
              <View style={styles.info}>
                <Text style={styles.name} numberOfLines={1}>{name}</Text>
                {!!role && <Text style={styles.role} numberOfLines={1}>{role}</Text>}
              </View>
              {iAmCreator && !m.is_me && (
                <TouchableOpacity
                  onPress={() => confirmRemove(m)}
                  disabled={busyId !== null}
                  style={styles.rowAction}
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  accessibilityRole="button"
                >
                  <Text style={styles.rowActionTxt}>{t('dogOwners.remove.action')}</Text>
                </TouchableOpacity>
              )}
              {!iAmCreator && m.is_me && (
                <TouchableOpacity
                  onPress={confirmLeave}
                  disabled={busyId !== null}
                  style={styles.rowAction}
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  accessibilityRole="button"
                >
                  <Text style={styles.rowActionTxt}>{t('dogOwners.leave.action')}</Text>
                </TouchableOpacity>
              )}
            </View>
          );
        })}
      </View>

      {iAmCreator && (
        <TouchableOpacity style={[styles.inviteBtn, rtl && styles.rowReverse]} onPress={onInvite} activeOpacity={0.8}>
          <UserPlus size={18} color={colors.primaryDark} />
          <Text style={styles.inviteTxt}>{t('dogOwners.invite')}</Text>
        </TouchableOpacity>
      )}
      <Text style={styles.hint}>{t(iAmCreator ? 'dogOwners.hintCreator' : 'dogOwners.hintMember')}</Text>
    </View>
  );
}

const makeStyles = (ty: ReturnType<typeof useTypography>) => StyleSheet.create({
  wrap: { gap: spacing.sm, marginTop: spacing.md },
  // тот же вид, что у подписей разделов на экране карточки собаки
  sectionLabel: {
    fontSize: 11,
    fontFamily: ty.font.heading,
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginTop: 6,
  },
  list: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 56 },
  rowReverse: { flexDirection: 'row-reverse' },
  initial: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: colors.primaryLight,
    alignItems: 'center', justifyContent: 'center',
  },
  initialTxt: { fontSize: 15, fontFamily: ty.font.heading, color: colors.primaryDeep },
  info: { flex: 1 },
  name: { ...ty.variants.body, fontFamily: ty.font.bodyBold, color: colors.ink },
  role: { ...ty.variants.xs, color: colors.textMuted },
  rowAction: { minHeight: 44, justifyContent: 'center' },
  rowActionTxt: { ...ty.variants.sm, fontFamily: ty.font.bodyBold, color: colors.danger },

  inviteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    minHeight: 48,
    borderRadius: radii.full,
    borderWidth: 1.5,
    borderColor: colors.primaryMid,
    backgroundColor: colors.primaryTint,
  },
  inviteTxt: { ...ty.variants.body, fontFamily: ty.font.bodyBold, color: colors.primaryDark },
  hint: { ...ty.variants.xs, color: colors.textMuted },
});
