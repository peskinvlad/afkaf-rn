-- Снимок от 2026-12-03 (feat/push-token). Запись/обновление своего push-токена.
-- SECURITY DEFINER; user_id = auth.uid(). Токен мог раньше принадлежать другому
-- аккаунту на этом же телефоне — перепривязываем. Кривой ввод — тихий no-op.
-- Гранты: REVOKE PUBLIC, anon; GRANT authenticated.
CREATE OR REPLACE FUNCTION public.register_push_token(p_token text, p_platform text, p_lang text, p_friend_walk boolean)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  insert into push_tokens (token, user_id, platform, lang, friend_walk)
  select p_token, auth.uid(), p_platform, p_lang, p_friend_walk
  where auth.uid() is not null and p_token ~ '^Expo(nent)?PushToken\[.+\]$'
  on conflict (token) do update
    set user_id = excluded.user_id, platform = excluded.platform,
        lang = excluded.lang, friend_walk = excluded.friend_walk, updated_at = now();
$function$;
