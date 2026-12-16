import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useApp } from '../hooks/useApp';
import { useTypography } from '../theme/fonts';
import { colors, spacing } from '../theme/tokens';

// Заглушка вместо старой карты (react-native-maps) на Android.
//
// С 16.12.2026 от Google Maps на Android отказались: ключа в сборке может не
// быть, а MapView без ключа РОНЯЕТ приложение при создании
// (java.lang.RuntimeException: API key not found). Поэтому на Android старая
// карта не рисуется никогда: если Mapbox недоступен (нет токена / нативной
// части), показываем этот экран, а не падаем. Кнопки и панели поверх карты
// остаются рабочими — экран живой, просто без подложки.
export function MapUnavailable() {
  const { t } = useApp();
  const ty = useTypography();
  return (
    <View style={styles.root} pointerEvents="none">
      <Text style={[ty.variants.body, styles.text]}>{t('map.unavailable')}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
  },
  text: { color: colors.textMuted, textAlign: 'center' },
});
