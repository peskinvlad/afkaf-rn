-- Снимок от 16.12.2026. Триггерная: создатель новой собаки сразу попадает в dog_members.
CREATE OR REPLACE FUNCTION public.dogs_add_creator_member()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  INSERT INTO dog_members (dog_id, user_id, via)
  VALUES (NEW.id, NEW.owner_id, 'creator')
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.dogs_add_creator_member() FROM PUBLIC, anon, authenticated;
