import React, { useMemo } from 'react';
import { View, Text, TouchableOpacity, Image, StyleSheet } from 'react-native';
import { Check, X } from 'lucide-react-native';
import { FriendEntry } from '../hooks/useFriends';
import { UserModMenuButton } from './UserModMenuButton';
import { colors, radii, shadows, spacing } from '../theme/tokens';
import { useTypography } from '../theme/fonts';

export type FriendCardTab = 'friends' | 'incoming' | 'outgoing';

function Avatar({ entry }: { entry: FriendEntry }) {
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);
  if (entry.avatar_url) {
    return <Image source={{ uri: entry.avatar_url }} style={styles.avatar} />;
  }
  const initial = (entry.display_name ?? '?').trim().charAt(0).toUpperCase() || '?';
  return (
    <View style={[styles.avatar, styles.avatarFallback]}>
      <Text style={styles.avatarInitial}>{initial}</Text>
    </View>
  );
}

// One friendship row: avatar + name + dog line + tab-specific actions.
// Shared between FriendsScreen (all three tabs) and NotificationsScreen
// (incoming only) — callbacks are optional, pass just the ones the tab uses.
export function FriendCard({
  entry,
  tab,
  rtl,
  busy,
  t,
  onAccept,
  onDecline,
  onRemove,
  onRevoke,
  onOpen,
}: {
  entry: FriendEntry;
  tab: FriendCardTab;
  rtl: boolean;
  busy: boolean;
  t: (key: string) => string;
  onAccept?: () => void;
  onDecline?: () => void;
  onRemove?: () => void;
  onRevoke?: () => void;
  // Тап по аватару/имени — открыть страницу друга (только вкладка «Друзья»).
  onOpen?: () => void;
}) {
  const ty = useTypography();
  const styles = useMemo(() => makeStyles(ty), [ty]);
  const dogLine = [entry.dog_icon ?? '🐕', entry.dog_name, entry.dog_breed].filter(Boolean).join(' ');

  return (
    <View style={[styles.card, rtl && styles.rowReverse]}>
      <TouchableOpacity
        style={[styles.cardOpen, rtl && styles.rowReverse]}
        onPress={onOpen}
        disabled={!onOpen}
        activeOpacity={0.7}
        accessibilityRole={onOpen ? 'button' : undefined}
      >
      <Avatar entry={entry} />
      <View style={styles.cardInfo}>
        {/* Исходящую заявку адресат не раскрывает до принятия → имени нет.
            Показываем нейтральный статус вместо «анонима». */}
        <Text style={styles.cardName} numberOfLines={1}>
          {entry.display_name ?? (tab === 'outgoing' ? t('friends.request_sent') : t('profile.anonymous'))}
        </Text>
        {!!(entry.dog_name || entry.dog_breed) && (
          <Text style={styles.cardDog} numberOfLines={1}>{dogLine}</Text>
        )}
        {/* Заявка пришла через «Помахать лапой» — человек гулял рядом. */}
        {tab === 'incoming' && entry.via === 'wave' && (
          <Text style={styles.cardDog} numberOfLines={1}>🐾 {t('friends.via_wave')}</Text>
        )}
      </View>
      </TouchableOpacity>

      <View style={[styles.cardActions, rtl && styles.rowReverse]}>
        <UserModMenuButton
          user={{
            userId: entry.other_user_id,
            displayName: entry.display_name,
            dogName: entry.dog_name,
            dogAvatar: entry.dog_icon,
          }}
        />
        {tab === 'friends' && (
          <TouchableOpacity style={styles.btnGhost} onPress={onRemove} disabled={busy} activeOpacity={0.7}>
            <Text style={styles.btnGhostTxt}>{t('friends.btn_remove')}</Text>
          </TouchableOpacity>
        )}
        {tab === 'incoming' && (
          <>
            <TouchableOpacity style={styles.btnIconPrimary} onPress={onAccept} disabled={busy} activeOpacity={0.7} hitSlop={{ top: 6, right: 3, bottom: 6, left: 6 }} accessibilityRole="button" accessibilityLabel={t('a11y.accept')}>
              <Check size={16} color={colors.white} />
            </TouchableOpacity>
            <TouchableOpacity style={styles.btnIconGhost} onPress={onDecline} disabled={busy} activeOpacity={0.7} hitSlop={{ top: 6, right: 6, bottom: 6, left: 3 }} accessibilityRole="button" accessibilityLabel={t('a11y.decline')}>
              <X size={16} color={colors.danger} />
            </TouchableOpacity>
          </>
        )}
        {tab === 'outgoing' && (
          <TouchableOpacity style={styles.btnGhost} onPress={onRevoke} disabled={busy} activeOpacity={0.7}>
            <Text style={styles.btnGhostTxt}>{t('friends.btn_revoke')}</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

const makeStyles = (ty: ReturnType<typeof useTypography>) => StyleSheet.create({
  rowReverse: { flexDirection: 'row-reverse' },

  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: spacing.md,
    ...shadows.sm,
  },
  avatar: { width: 48, height: 48, borderRadius: 24 },
  avatarFallback: { backgroundColor: colors.primaryDark, alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { fontSize: 18, fontFamily: ty.font.heading, color: colors.white },

  cardOpen: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  cardInfo: { flex: 1, gap: 2 },
  cardName: { ...ty.variants.h3, color: colors.ink },
  cardDog: { ...ty.variants.sm, color: colors.textMuted },

  cardActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },

  btnGhost: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.full,
    borderWidth: 1,
    borderColor: colors.border,
  },
  btnGhostTxt: { ...ty.variants.sm, fontFamily: ty.font.bodyBold, color: colors.textSecondary },

  btnIconGhost: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnIconPrimary: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.primaryDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
