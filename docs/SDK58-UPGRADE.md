# Апгрейд до Expo SDK 58 — ветка `chore/sdk58`

Дата: 30.11.2026. Ветка от main `12c0803` (код версии 1.1.0, карта Mapbox).
Только апгрейд, без новых фич. **В main не сливать до проверки на телефоне.**
Разведка и план Live Activity — `docs/SDK58-LIVE-ACTIVITY-RECON.md` (ветка
`docs/sdk58-live-activity-push`). Старая проба `exp/mapbox-sdk58` больше не нужна.

## Что сделано

- Expo 54 → **58.0.26**, React Native 0.81.5 → **0.88.1**, React 19.1 → 19.3.
  Версии остальных библиотек — из списка, который SDK 58 несёт с собой
  (`node_modules/expo/bundledNativeModules.json`); расхождений нет.
- `@rnmapbox/maps` 10.3.18 (без изменений), `expo-screen-capture` → 58.0.6,
  `react-native-gesture-handler` 2 → **3**, reanimated 4.7.1, `react-native-maps`
  1.20.1 → 1.29.11.
- Правки кода, без которых не проходит проверка типов:
  `StyleSheet.absoluteFillObject` → `absoluteFill` (12 файлов), `expo-file-system`
  явной зависимостью, фолбэк для `AppState.currentState = null` (DevPanel), тип ref
  у ScrollView (DogProfileScreen), `@ts-expect-error` на `MarkerAnimated` (2 места,
  только запасная карта Apple).
- Патч `react-native-maps+1.20.1.patch` отключён: к 1.29 он не подходит.
- `eas.json`: закрепление образа Xcode 26 снято во всех iOS-профилях.
- `version` → **1.2.0**: нативное изменение, по воздуху с 1.1.0 несовместимо.

## Что проверено из облака

`tsc --noEmit` чисто · `expo config` собирается · `expo prebuild --clean` для iOS
проходит: плагин Mapbox встаёт в Podfile, в Info.plist есть
`UIApplicationSceneManifest`, `UIBackgroundModes` = только `location` · тесты
`test-mapbox-geo`, `heat-table`, `winter-table` проходят.

**Не проверено (нужна сборка):** pod install и компиляция iOS, запуск на телефоне.

## Чек-лист на dev-сборке (профиль `development-mapbox`)

1. Сборка прошла, приложение стартует.
2. Карта Mapbox: стиль afkaf, метки, сжатие при отдалении, домашняя зона.
3. Свайп «назад», закрытие шторок, свайп старта прогулки (gesture-handler 3).
4. Прогулка 20+ минут с выключенным экраном: трек не рвётся; автозавершение дома.
5. Уведомления: все виды из DevPanel «Показать сейчас», кнопка с экрана блокировки,
   звуки.
6. Вход Apple и вход Google на чистой установке (сцены меняют путь редиректов).
7. Экран настройки зоны: скриншот чёрный.
8. Запасная карта Apple (DevPanel → карта Apple): маркер «я» не прыгает, метки не
   пропадают. Если прыгает — это довод убрать `react-native-maps` в 1.2 совсем.

## Открытые решения

- Убирать ли `react-native-maps` (запасную карту) в 1.2 — после пары недель жизни
  1.1.0 без отката.
- Android: compileSdk 37, проверять отдельно в `exp/android`.
