// app.config.js — тонкая надстройка над статичным app.json.
//
// Expo сам читает app.json и передаёт его содержимое сюда как `config`.
// Здесь делаем три вещи (по порядку, каждая независима):
//   1) подключаем config-плагин expo-notifications с кастомными звуками — ВСЕГДА;
//   2) дописываем ключ Google Maps для Android из GOOGLE_MAPS_ANDROID_API_KEY —
//      если переменная задана (иначе warn, не падаем);
//   3) при APP_VARIANT=dev — отдельное dev-приложение рядом с TestFlight/стором.
//
// Mapbox: нативная часть @rnmapbox/maps подключена для ВСЕХ вариантов и обеих
// платформ (с 1.1.0 это карта по умолчанию, в т.ч. на Android — android-3).
// Ключ Google Maps на Android всё ещё нужен: react-native-maps остаётся в сборке
// как запасная карта (рубильник DEFAULT_MAP_ENGINE / DevPanel), а он без ключа
// РОНЯЕТ приложение при создании MapView.
// Без APP_VARIANT конфиг остаётся обычным com.afkaf.app — ровно то, что нужно
// профилю production-android (проверка: `npx expo config --type public --json`).
//
// APP_VARIANT=dev — отдельное dev-приложение рядом с TestFlight/стором:
//   • имя «afkaf dev», bundle id (iOS) и package (Android) com.afkaf.app.dev;
//   • extra.appVariant = 'dev' — по нему JS узнаёт dev-приложение
//     (src/constants/appVariant.ts): DevPanel открывается без входа в аккаунт.
//
// scheme намеренно НЕ меняется (остаётся afkaf://): редирект входа через Google
// в Supabase разрешён только для afkaf://auth/callback.

const { withInfoPlist } = require('expo/config-plugins');

const DEV_BUNDLE_ID = 'com.afkaf.app.dev';

// expo-task-manager (его плагин Expo подключает сам) молча добавляет в
// UIBackgroundModes режим "fetch". Фоновой подгрузки (BackgroundFetch) в
// приложении нет — Apple отклоняет неиспользуемые режимы. Вычёркиваем "fetch",
// "location" (запись прогулки) оставляем. Должен стоять в plugins ПЕРЕД
// 'expo-task-manager': действия withInfoPlist выполняются в ОБРАТНОМ порядке
// подключения (раньше подключён — позже выполнится), так что наш фильтр
// отрабатывает уже после того, как task-manager добавил "fetch". Проверено:
// `npx expo config --type introspect` → ios.infoPlist.UIBackgroundModes = ["location"].
const withoutBackgroundFetch = (config) =>
  withInfoPlist(config, (cfg) => {
    const modes = cfg.modResults.UIBackgroundModes;
    if (Array.isArray(modes)) {
      cfg.modResults.UIBackgroundModes = modes.filter((m) => m !== 'fetch');
    }
    return cfg;
  });

// Кастомные звуки уведомлений. Config-плагин expo-notifications бандлит их при
// prebuild: на iOS — в бандл (ссылка по имени файла в content.sound), на Android
// — в res/raw (ссылка по имени в sound канала). Нужно для ВСЕХ вариантов.
const NOTIFICATION_SOUNDS = [
  './assets/sounds/afkaf_home.wav',
  './assets/sounds/afkaf_checkin.wav',
  './assets/sounds/afkaf_alert.wav',
  './assets/sounds/afkaf_notify.wav',
];

module.exports = ({ config }) => {
  // 1) Плагин уведомлений — всегда. icon: белый силуэт на прозрачном фоне для
  //    small-icon статус-бара Android (без него expo берёт app icon → белый
  //    квадрат); Android рисует его по альфа-маске, тон задаёт color. На iOS
  //    icon/color игнорируются (там small-icon берётся из app icon).
  let next = {
    ...config,
    plugins: [
      ...(config.plugins ?? []),
      [
        'expo-notifications',
        {
          sounds: NOTIFICATION_SOUNDS,
          icon: './assets/notification-icon.png',
          color: '#2c5f25',
        },
      ],
      // Порядок важен: фильтр ПЕРЕД task-manager (см. комментарий у функции).
      // task-manager указан явно, иначе Expo подключит его сам в конце.
      withoutBackgroundFetch,
      'expo-task-manager',
      // Нативная часть Mapbox (feat/mapbox). Нативное изменение: сборки с этой
      // ветки несовместимы по OTA с 1.0.0 — перед релизом поднять version до 1.1.0.
      '@rnmapbox/maps',
    ],
  };

  // 2) Ключ Google Maps для Android. react-native-maps читает его из манифеста
  //    (com.google.android.geo.API_KEY). Без ключа карта на Android не «серая»,
  //    а РОНЯЕТ приложение при создании MapView
  //    (java.lang.RuntimeException: API key not found). Ключ НЕ в git.
  const apiKey = process.env.GOOGLE_MAPS_ANDROID_API_KEY;
  if (apiKey) {
    next = {
      ...next,
      android: {
        ...next.android,
        config: {
          ...next.android?.config,
          googleMaps: {
            ...next.android?.config?.googleMaps,
            apiKey,
          },
        },
      },
    };
  } else {
    console.warn(
      '[app.config] GOOGLE_MAPS_ANDROID_API_KEY не задан — конфиг собран без ' +
        'ключа Google Maps. На Android карта упадёт при открытии. Задайте ' +
        'переменную в EAS (окружения development/preview/production) для рабочей карты.'
    );
  }

  // 3) dev-вариант — только по APP_VARIANT=dev (production-android его не задаёт,
  //    поэтому собирается обычный com.afkaf.app без изменений имени/пакета).
  if (process.env.APP_VARIANT !== 'dev') return next;

  const googleMapsApiKey = process.env.GOOGLE_MAPS_ANDROID_API_KEY;

  // Локальный запуск без переменной (например `expo start` без EAS-окружения):
  // не падаем на чтении конфига, просто не добавляем ключ. Предупреждаем явно,
  // потому что Android-сборка без ключа для главной карты непригодна (см. выше).
  if (!googleMapsApiKey) {
    console.warn(
      '[app.config] GOOGLE_MAPS_ANDROID_API_KEY не задан — dev-конфиг собран без ' +
        'ключа Google Maps. Android-сборка с таким конфигом упадёт на главной ' +
        'карте. Для iOS и для `expo start` это не важно.'
    );
  }

  return {
    ...next,
    name: 'afkaf dev',
    ios: {
      ...next.ios,
      bundleIdentifier: DEV_BUNDLE_ID,
    },
    android: {
      ...next.android,
      package: DEV_BUNDLE_ID,
    },
    extra: {
      ...next.extra,
      appVariant: 'dev',
    },
  };
};
