import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabase';
import { fetchMyDogs } from './myDogs';

// Совладельцы собаки: приглашения, список владельцев, общий список прогулок,
// выбор собаки для прогулки. Вся запись идёт серверными функциями
// (supabase/migrations/2026-12-16_dog_sharing.sql) — клиент напрямую в
// dog_members / dog_invites не пишет.
//
// Правила (решения владельца 16.12.2026): приглашает и убирает других только
// создатель собаки; совладелец может только выйти сам; чужие прогулки по общей
// собаке показываются без маршрута.

export const DOG_INVITE_PATH = 'join-dog';
// Код приглашения — 16 hex-символов (см. create_dog_invite). Проверяем форму до
// запроса, чтобы мусорные ссылки не доходили до базы.
export const DOG_INVITE_CODE_RE = /^[0-9a-f]{16}$/;

export function dogInviteLink(code: string): string {
  return `afkaf://${DOG_INVITE_PATH}/${code}`;
}

export interface DogMember {
  user_id: string;
  name: string | null;
  is_creator: boolean;
  is_me: boolean;
}

export interface DogInvitePreview {
  status: 'ok' | 'member' | 'gone';
  dog_id?: string;
  dog?: { id: string; name: string | null; breed: string | null; icon: string | null; photo_url: string | null };
  inviter_name?: string | null;
}

export interface DogWalkFeedRow {
  id: string;
  dog_id: string | null;
  dog_name: string | null;
  user_id: string;
  walker_name: string | null;
  is_me: boolean;
  started_at: string;
  duration_s: number | null;
  duration_min: number | null;
  distance_km: number | null;
  steps: number | null;
}

export interface DogStats {
  dog_id: string;
  members: number;
  walks: number;
  km: number;
}

type RpcError = { message: string; code?: string } | null;

export async function createDogInvite(dogId: string): Promise<{ code: string | null; error: RpcError }> {
  const { data, error } = await supabase.rpc('create_dog_invite', { p_dog: dogId });
  return { code: typeof data === 'string' ? data : null, error };
}

export async function getDogInvite(code: string): Promise<DogInvitePreview> {
  const { data, error } = await supabase.rpc('get_dog_invite', { p_code: code });
  if (error || !data) return { status: 'gone' };
  return data as DogInvitePreview;
}

export async function acceptDogInvite(
  code: string,
  mergeDogId: string | null,
  keepMine: boolean,
): Promise<{ dogId: string | null; error: RpcError }> {
  const { data, error } = await supabase.rpc('accept_dog_invite', {
    p_code: code,
    p_merge_dog: mergeDogId,
    p_keep_mine: keepMine,
  });
  const dogId = (data as { dog_id?: string } | null)?.dog_id ?? null;
  return { dogId, error };
}

export async function getDogMembers(dogId: string): Promise<DogMember[]> {
  const { data, error } = await supabase.rpc('get_dog_members', { p_dog: dogId });
  if (error) {
    console.warn('[dogSharing] get_dog_members:', error.message);
    return [];
  }
  return (data ?? []) as DogMember[];
}

export async function leaveDog(dogId: string): Promise<RpcError> {
  const { error } = await supabase.rpc('leave_dog', { p_dog: dogId });
  return error;
}

export async function removeDogMember(dogId: string, userId: string): Promise<RpcError> {
  const { error } = await supabase.rpc('remove_dog_member', { p_dog: dogId, p_user: userId });
  return error;
}

export async function getDogWalksFeed(limit: number): Promise<DogWalkFeedRow[] | null> {
  const { data, error } = await supabase.rpc('get_dog_walks_feed', { p_limit: limit });
  if (error) {
    console.warn('[dogSharing] get_dog_walks_feed:', error.message);
    return null;
  }
  return (data ?? []) as DogWalkFeedRow[];
}

export async function getMyDogsStats(): Promise<DogStats[]> {
  const { data, error } = await supabase.rpc('get_my_dogs_stats');
  if (error) {
    console.warn('[dogSharing] get_my_dogs_stats:', error.message);
    return [];
  }
  return (data ?? []) as DogStats[];
}

// ── Объединение карточек ────────────────────────────────────────────────────
// Кандидат на объединение — моя собака с тем же именем, что у приглашающей.
// Сервер разрешит объединить её, только если я её создал и я в ней один;
// здесь только подсказка, кого предложить.
export function sameDogName(a: string | null | undefined, b: string | null | undefined): boolean {
  const norm = (s: string | null | undefined) => (s ?? '').trim().toLocaleLowerCase();
  return norm(a) !== '' && norm(a) === norm(b);
}

// ── С какой собакой я гуляю ─────────────────────────────────────────────────
// Раньше прогулка брала «любую одну» собаку. Теперь: последняя выбранная
// (если к ней ещё есть доступ), иначе самая ранняя из моих.
const WALK_DOG_KEY = 'walk_dog_id';

export interface WalkDog {
  id: string;
  name: string | null;
  icon: string | null;
}

export async function loadWalkDogs(userId: string): Promise<{ dogs: WalkDog[]; current: WalkDog | null }> {
  const { data } = await fetchMyDogs<WalkDog>(userId, 'id, name, icon');
  const dogs = data ?? [];
  if (dogs.length === 0) return { dogs, current: null };
  let preferred: string | null = null;
  try {
    preferred = await AsyncStorage.getItem(WALK_DOG_KEY);
  } catch {
    // хранилище недоступно — берём первую
  }
  const current = dogs.find((d) => d.id === preferred) ?? dogs[0];
  return { dogs, current };
}

export async function saveWalkDog(dogId: string): Promise<void> {
  try {
    await AsyncStorage.setItem(WALK_DOG_KEY, dogId);
  } catch {
    // не критично: в следующий раз возьмём первую
  }
}
