import { useCallback, useEffect, useState } from 'react';
import * as Linking from 'expo-linking';
import { DOG_INVITE_CODE_RE, DOG_INVITE_PATH } from '../lib/dogSharing';

export interface UseDeepLinkResult {
  pendingFriendId: string | null;
  clearPendingFriend: () => void;
  /** Код приглашения в совладельцы собаки (afkaf://join-dog/CODE). */
  pendingDogInvite: string | null;
  clearPendingDogInvite: () => void;
}

// Standard 8-4-4-4-12 hex UUID shape (any version). Validated before the id
// ever reaches a query so malformed/garbage deep links are dropped silently
// instead of hitting the database.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Handles both the standalone/dev-client form (afkaf://add-friend/USER_ID)
// and the Expo Go form (exp://host/--/add-friend/USER_ID) — expo-linking's
// parse() normalizes the "--/" redirect prefix for us either way.
function extractFriendId(url: string): string | null {
  const { hostname, path } = Linking.parse(url);
  const segments = [hostname, ...(path ? path.split('/') : [])].filter(
    (s): s is string => !!s
  );
  const idx = segments.indexOf('add-friend');
  if (idx === -1 || !segments[idx + 1]) return null;
  const candidate = segments[idx + 1];
  return UUID_RE.test(candidate) ? candidate : null;
}

// afkaf://join-dog/CODE — приглашение в совладельцы собаки. Та же разборка
// сегментов, что у add-friend; код проверяется по форме до запроса в базу.
function extractDogInvite(url: string): string | null {
  const { hostname, path } = Linking.parse(url);
  const segments = [hostname, ...(path ? path.split('/') : [])].filter(
    (s): s is string => !!s
  );
  const idx = segments.indexOf(DOG_INVITE_PATH);
  if (idx === -1 || !segments[idx + 1]) return null;
  const candidate = segments[idx + 1].toLowerCase();
  return DOG_INVITE_CODE_RE.test(candidate) ? candidate : null;
}

export function useDeepLink(): UseDeepLinkResult {
  const [pendingFriendId, setPendingFriendId] = useState<string | null>(null);
  const [pendingDogInvite, setPendingDogInvite] = useState<string | null>(null);

  const handleUrl = useCallback((url: string | null) => {
    if (!url) return;
    const friendId = extractFriendId(url);
    if (friendId) setPendingFriendId(friendId);
    const dogInvite = extractDogInvite(url);
    if (dogInvite) setPendingDogInvite(dogInvite);
  }, []);

  useEffect(() => {
    Linking.getInitialURL().then(handleUrl);
    const subscription = Linking.addEventListener('url', ({ url }) => handleUrl(url));
    return () => subscription.remove();
  }, [handleUrl]);

  const clearPendingFriend = useCallback(() => setPendingFriendId(null), []);
  const clearPendingDogInvite = useCallback(() => setPendingDogInvite(null), []);

  return { pendingFriendId, clearPendingFriend, pendingDogInvite, clearPendingDogInvite };
}
