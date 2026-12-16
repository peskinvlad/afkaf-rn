-- Снимок от 16.12.2026 (совладельцы собаки, заход 2). Выключатель пуша «совладелец вышел гулять» (push_tokens.co_walk) для своего токена.
-- Гранты: REVOKE PUBLIC, anon; GRANT authenticated, service_role.
CREATE OR REPLACE FUNCTION public.set_push_co_walk(p_token text, p_on boolean)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  UPDATE push_tokens SET co_walk = coalesce(p_on, true), updated_at = now()
  WHERE token = p_token AND user_id = auth.uid();
$function$;
