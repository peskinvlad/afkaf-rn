-- Снимок от 16.12.2026 (совладельцы собаки, заход 1). «Я в списке доступа этой собаки?»
-- SECURITY DEFINER — чтобы политики dogs и dog_members не уходили в рекурсию.
CREATE OR REPLACE FUNCTION public.is_dog_member(p_dog uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM dog_members m
    WHERE m.dog_id = p_dog AND m.user_id = auth.uid()
  );
$function$;
REVOKE ALL ON FUNCTION public.is_dog_member(uuid) FROM PUBLIC;
-- anon тоже: политика dogs написана для роли public, гость без входа должен
-- получать «нет», а не ошибку прав на функцию.
GRANT EXECUTE ON FUNCTION public.is_dog_member(uuid) TO anon, authenticated, service_role;
