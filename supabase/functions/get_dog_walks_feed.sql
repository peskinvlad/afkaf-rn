-- Снимок от 16.12.2026 (совладельцы собаки, заход 2). Общий список прогулок: мои + прогулки совладельцев с моими собаками. path НЕ отдаётся.
-- Гранты: REVOKE PUBLIC, anon; GRANT authenticated, service_role.
CREATE OR REPLACE FUNCTION public.get_dog_walks_feed(p_limit integer DEFAULT 20)
 RETURNS TABLE(id uuid, dog_id uuid, dog_name text, user_id uuid, walker_name text,
               is_me boolean, started_at timestamptz, duration_s integer,
               duration_min integer, distance_km double precision, steps integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT w.id, w.dog_id, d.name, w.user_id,
         nullif(split_part(btrim(p.display_name), ' ', 1), ''),
         (w.user_id = auth.uid()),
         w.started_at, w.duration_s, w.duration_min, w.distance_km, w.steps
  FROM walk_history w
  LEFT JOIN dogs d     ON d.id = w.dog_id
  LEFT JOIN profiles p ON p.id = w.user_id
  WHERE auth.uid() IS NOT NULL
    AND (w.user_id = auth.uid()
         OR w.dog_id IN (SELECT m.dog_id FROM dog_members m WHERE m.user_id = auth.uid()))
  ORDER BY w.started_at DESC
  LIMIT least(greatest(coalesce(p_limit, 20), 1), 50);
$function$;
