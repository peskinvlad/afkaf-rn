-- Снимок от 16.12.2026 (совладельцы собаки, заход 2). Итоги по моим собакам: владельцев, прогулок, км (км — только засчитанные).
-- Гранты: REVOKE PUBLIC, anon; GRANT authenticated, service_role.
CREATE OR REPLACE FUNCTION public.get_my_dogs_stats()
 RETURNS TABLE(dog_id uuid, members integer, walks integer, km double precision)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT m.dog_id,
         (SELECT count(*)::int FROM dog_members x WHERE x.dog_id = m.dog_id),
         (SELECT count(*)::int FROM walk_history w WHERE w.dog_id = m.dog_id),
         (SELECT coalesce(sum(w.distance_km), 0) FROM walk_history w
           WHERE w.dog_id = m.dog_id AND w.is_valid)
  FROM dog_members m
  WHERE m.user_id = auth.uid();
$function$;
