import { supabase } from './supabase';
import { logEvent } from './analytics';

// Friendship request actions shared by FriendsScreen and NotificationsScreen.
// Each returns an error message, or null on success — callers decide how loud
// to be about failures.

// RLS: only the addressee may update status (friendships_update policy).
export async function acceptRequest(friendshipId: string): Promise<string | null> {
  const { error } = await supabase
    .from('friendships')
    .update({ status: 'accepted' })
    .eq('id', friendshipId);
  if (!error) logEvent('friend_request_accepted');
  return error?.message ?? null;
}

// Decline DELETEs the row instead of setting status='declined': a declined
// row lives forever, and UNIQUE(requester_id, addressee_id) would then block
// the requester from ever asking again. Deleting returns that right.
// RLS: friendships_delete allows either side to delete.
export async function declineRequest(friendshipId: string): Promise<string | null> {
  const { error } = await supabase
    .from('friendships')
    .delete()
    .eq('id', friendshipId);
  return error?.message ?? null;
}

// Removing an accepted friend / revoking an outgoing request is the same
// row delete as declining.
export const removeFriendship = declineRequest;

// Send a fresh request to a user we discovered elsewhere (e.g. the nearby
// list) — same insert AddFriendSheet does, but keyed by an addressee we
// already hold. RLS friendships_insert requires requester_id = auth.uid().
// Returns an error message, or null on success.
export async function sendFriendRequest(addresseeId: string): Promise<string | null> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return 'not_authenticated';
  const { error } = await supabase
    .from('friendships')
    .insert({ requester_id: user.id, addressee_id: addresseeId, status: 'pending', via: 'nearby' });
  if (!error) logEvent('friend_request_sent', { via: 'nearby' });
  return error?.message ?? null;
}

// «Помахать лапой» — заявка скрытым соседям (серая лапка «ещё N рядом»).
// Клиент НЕ знает, кто они: RPC wave_nearby (SECURITY DEFINER) сама находит
// гуляющих рядом в режиме «только друзья» и кладёт им pending-заявку от нас;
// назад приходит только число отправленных. Работает только во время своей
// прогулки (место сервер берёт из нашей строки active_walks). Правила и лимиты —
// supabase/functions/wave_nearby.sql.
export type WaveResult =
  | { ok: true; sent: number }
  | { ok: false; reason: 'limit' | 'no_walk' | 'error' };

export async function waveNearby(): Promise<WaveResult> {
  const { data, error } = await supabase.rpc('wave_nearby');
  if (error) {
    if (error.code === 'PT429') return { ok: false, reason: 'limit' };
    if (error.code === 'PT409') return { ok: false, reason: 'no_walk' };
    console.warn('[friendships] wave_nearby error:', error.message);
    return { ok: false, reason: 'error' };
  }
  const sent = typeof data === 'number' ? data : 0;
  if (sent > 0) logEvent('friend_wave_sent', { n: sent });
  return { ok: true, sent };
}
