-- Снимок от 2026-12-03 (feat/push-token). Удаление своего push-токена при выходе.
-- SECURITY DEFINER; удаляет только строку текущего пользователя.
-- Гранты: REVOKE PUBLIC, anon; GRANT authenticated.
CREATE OR REPLACE FUNCTION public.unregister_push_token(p_token text)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  delete from push_tokens where token = p_token and user_id = auth.uid();
$function$;
