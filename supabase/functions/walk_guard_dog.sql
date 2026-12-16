-- Снимок от 16.12.2026 (совладельцы собаки, заход 2). Триггерная (walk_history INSERT, active_walks INSERT/UPDATE OF dog_id): чужой dog_id обнуляется.
-- Гранты: REVOKE PUBLIC, anon, authenticated (триггерная).
CREATE OR REPLACE FUNCTION public.walk_guard_dog()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.dog_id IS NOT NULL AND auth.uid() IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM dog_members m
                     WHERE m.dog_id = NEW.dog_id AND m.user_id = NEW.user_id) THEN
    NEW.dog_id := NULL;
  END IF;
  RETURN NEW;
END;
$function$;
