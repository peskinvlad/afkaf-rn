// Push-токен устройства для серверных пушей («друг вышел гулять» и т.п.).
// План: docs/SERVER-PUSH-PLAN.md. Шаг 2: получить токен Expo после входа и
// записать его на сервер; при выходе — удалить.
//
// ПРАВИЛА:
// - разрешение на уведомления здесь НЕ запрашиваем — берём токен, только если
//   оно уже выдано (запрос живёт в ensurePermission у боевых уведомлений);
// - таблица push_tokens закрыта для клиента: только RPC register_push_token /
//   unregister_push_token (SECURITY DEFINER, user_id = auth.uid());
// - любая ошибка глушится: пуши не должны ронять приложение или мешать входу;
// - чистый JS (expo-notifications уже в сборке) — OTA-пригодно.
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { requireOptionalNativeModule } from 'expo';
import { supabase } from './supabase';
import { isNotificationsAvailable } from './notifications';

const TOKEN_KEY = 'push_token_registered'; // последний токен, записанный на сервер
const SIG_KEY = 'push_token_sig'; // что именно записали (чтобы не дёргать сервер зря)
const DEBUG_KEY = 'push_token_debug'; // последний итог — строка для DevPanel
export const FRIEND_WALK_NOTIF_KEY = 'notif_type_friend_walk'; // выключатель, по умолчанию вкл.

const RESYNC_MS = 24 * 60 * 60 * 1000;

type PushLang = 'he' | 'en' | 'ru';

// Модуль получения токена — отдельный нативный модуль; на сборке без него
// статический импорт expo-notifications бросил бы на загрузке бандла.
const hasTokenModule = requireOptionalNativeModule('ExpoPushTokenManager') != null;

function lib(): typeof import('expo-notifications') | null {
  if (!isNotificationsAvailable || !hasTokenModule) return null;
  return require('expo-notifications') as typeof import('expo-notifications');
}

function projectId(): string | undefined {
  return (
    (Constants.expoConfig?.extra as any)?.eas?.projectId ??
    (Constants as any).easConfig?.projectId
  );
}

async function setDebug(text: string): Promise<void> {
  try {
    await AsyncStorage.setItem(DEBUG_KEY, `${new Date().toISOString().slice(0, 16)} · ${text}`);
  } catch {
    /* ignore */
  }
}

export async function getPushTokenDebug(): Promise<string> {
  try {
    return (await AsyncStorage.getItem(DEBUG_KEY)) ?? 'ещё не запрашивался';
  } catch {
    return 'нет данных';
  }
}

export async function loadFriendWalkEnabled(): Promise<boolean> {
  return (await AsyncStorage.getItem(FRIEND_WALK_NOTIF_KEY)) !== 'false';
}

// Пуш «совладелец вышел гулять с нашей собакой» — отдельный выключатель
// (push_tokens.co_walk, по умолчанию вкл.; сервер: set_push_co_walk).
export const CO_WALK_NOTIF_KEY = 'notif_type_co_walk';
export async function loadCoWalkEnabled(): Promise<boolean> {
  return (await AsyncStorage.getItem(CO_WALK_NOTIF_KEY)) !== 'false';
}

let inFlight: Promise<void> | null = null;

// Вызывать после входа, при старте с живой сессией и при смене языка.
// force — обойти суточный кэш (кнопка в DevPanel, смена выключателя).
export function syncPushToken(lang: string, force = false): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = doSync(lang, force).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function doSync(lang: string, force: boolean): Promise<void> {
  try {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') return;
    const N = lib();
    if (!N) return setDebug('модуль токена не в этой сборке');

    const { data } = await supabase.auth.getSession();
    const userId = data.session?.user?.id;
    if (!userId) return; // гостю токен не нужен

    const perm = await N.getPermissionsAsync();
    if (!perm.granted) return setDebug('нет разрешения на уведомления');

    const pid = projectId();
    if (!pid) return setDebug('нет projectId в конфиге');

    const pushLang: PushLang = lang === 'en' || lang === 'ru' ? lang : 'he';
    const friendWalk = await loadFriendWalkEnabled();
    const coWalk = await loadCoWalkEnabled();

    const token = (await N.getExpoPushTokenAsync({ projectId: pid })).data;
    if (!token) return setDebug('токен пустой');

    const sig = `${userId}|${token}|${pushLang}|${friendWalk}|${coWalk}`;
    if (!force) {
      const prev = await AsyncStorage.getItem(SIG_KEY);
      if (prev) {
        const [prevSig, at] = prev.split('@');
        if (prevSig === sig && Date.now() - Number(at) < RESYNC_MS) return;
      }
    }

    const { error } = await supabase.rpc('register_push_token', {
      p_token: token,
      p_platform: Platform.OS,
      p_lang: pushLang,
      p_friend_walk: friendWalk,
    });
    if (error) return setDebug(`токен есть, сервер отказал: ${error.message.slice(0, 80)}`);

    // Выключатель пуша совладельцам хранится отдельной колонкой: регистрация
    // токена её не трогает. Ошибку не считаем провалом — токен уже записан.
    const co = await supabase.rpc('set_push_co_walk', { p_token: token, p_on: coWalk });
    if (co.error) console.warn('[pushToken] set_push_co_walk:', co.error.message);

    await AsyncStorage.multiSet([
      [TOKEN_KEY, token],
      [SIG_KEY, `${sig}@${Date.now()}`],
    ]);
    await setDebug(`записан: ${token.slice(0, 28)}…`);
  } catch (e: any) {
    await setDebug(`ошибка: ${String(e?.message ?? e).slice(0, 120)}`);
  }
}

// Вызывать ПЕРЕД supabase.auth.signOut() — после выхода сервер уже не знает,
// чей это токен. Не бросает и не ждёт дольше пары секунд: выход важнее.
export async function unregisterPushToken(): Promise<void> {
  try {
    const token = await AsyncStorage.getItem(TOKEN_KEY);
    await AsyncStorage.multiRemove([TOKEN_KEY, SIG_KEY, DEBUG_KEY]);
    if (!token) return;
    await Promise.race([
      supabase.rpc('unregister_push_token', { p_token: token }),
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);
  } catch {
    /* выход не должен ломаться из-за пушей */
  }
}

// DevPanel: тестовый серверный пуш самому себе (режим test функции
// push-friend-walk). Возвращает короткую строку с итогом для показа.
export async function sendServerPushTest(): Promise<string> {
  try {
    const { data, error } = await supabase.functions.invoke('push-friend-walk', { body: { test: true } });
    if (error) return `ошибка вызова: ${String(error.message).slice(0, 100)}`;
    if (data?.reason === 'no_token') return 'в базе нет токена этого аккаунта';
    const t = Array.isArray(data?.tickets) ? data.tickets : [];
    const bad = t.find((x: any) => x?.status !== 'ok');
    if (bad) return `сервис доставки отказал: ${bad.error ?? bad.message ?? '?'}`;
    const receipts = data?.receipts ? Object.values(data.receipts as Record<string, any>) : [];
    const badR = receipts.find((r: any) => r?.status !== 'ok') as any;
    if (badR) return `Apple/Google отказал: ${badR?.details?.error ?? badR?.message ?? '?'}`;
    return receipts.length ? 'отправлен и принят — жди пуш' : 'отправлен — жди пуш (квитанции ещё нет)';
  } catch (e: any) {
    return `ошибка: ${String(e?.message ?? e).slice(0, 100)}`;
  }
}
