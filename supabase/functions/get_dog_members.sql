-- Снимок от 16.12.2026 (совладельцы собаки, заход 2). Список владельцев собаки (имя — первое слово). Только для тех, кто в списке.
-- Гранты: REVOKE PUBLIC, anon; GRANT authenticated, service_role.
CREATE OR REPLACE FUNCTION public.get_dog_members(p_dog uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'user_id',    m.user_id,
           'name',       nullif(split_part(btrim(p.display_name), ' ', 1), ''),
           'is_creator', (m.user_id = d.owner_id),
           'is_me',      (m.user_id = auth.uid())
         ) ORDER BY (m.user_id = d.owner_id) DESC, m.added_at ASC), '[]'::jsonb)
  FROM dog_members m
  JOIN dogs d ON d.id = m.dog_id
  LEFT JOIN profiles p ON p.id = m.user_id
  WHERE m.dog_id = p_dog
    AND public.is_dog_member(p_dog);
$function$;
