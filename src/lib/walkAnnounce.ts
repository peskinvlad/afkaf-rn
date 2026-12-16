// «Сообщать друзьям о моих прогулках» — сторона ГУЛЯЮЩЕГО (получатель решает
// своим выключателем friend_walk, см. lib/pushToken).
//
// Как это работает: у строки active_walks есть флаг `announce`. Сервер шлёт пуш
// «друг на прогулке» только про строку с announce = true (триггеры
// active_walks_notify_friends на INSERT и на смену announce false → true,
// плюс проверка в push_claim_friend_walk). Клиент первую минуту прогулки пишет
// announce = false и показывает баннер «Через минуту друзья узнают о прогулке»
// с кнопкой «Не сообщать»; не нажали — флаг становится true и пуш уходит.
// Старые сборки флаг не шлют → DEFAULT true → пуш сразу, как раньше.
import AsyncStorage from '@react-native-async-storage/async-storage';

export const ANNOUNCE_WALKS_KEY = 'notif_announce_my_walks'; // по умолчанию вкл.
export const LAST_ANNOUNCE_AT_KEY = 'walk_last_announce_at';

// Сколько от старта прогулки можно передумать.
export const ANNOUNCE_DELAY_MS = 60_000;
// Зеркало серверного правила «не чаще раза в 3 часа» (push_log): если недавно
// уже сообщали, баннер не показываем — пуш всё равно не уйдёт.
export const ANNOUNCE_REPEAT_MS = 3 * 60 * 60 * 1000;

export async function loadAnnounceEnabled(): Promise<boolean> {
  return (await AsyncStorage.getItem(ANNOUNCE_WALKS_KEY)) !== 'false';
}

export async function setAnnounceEnabled(value: boolean): Promise<void> {
  await AsyncStorage.setItem(ANNOUNCE_WALKS_KEY, value ? 'true' : 'false');
}

export async function loadLastAnnounceAt(): Promise<number> {
  const raw = await AsyncStorage.getItem(LAST_ANNOUNCE_AT_KEY);
  const n = raw ? Number(raw) : 0;
  return Number.isFinite(n) ? n : 0;
}

export async function saveLastAnnounceAt(ms: number): Promise<void> {
  await AsyncStorage.setItem(LAST_ANNOUNCE_AT_KEY, String(ms));
}

// Тихие часы сервера — 23:00–07:00 по Израилю; пользователи в Израиле, поэтому
// берём час телефона (в Hermes нет надёжного Intl с часовыми поясами).
export function isQuietHoursNow(now: Date = new Date()): boolean {
  const h = now.getHours();
  return h >= 23 || h < 7;
}
