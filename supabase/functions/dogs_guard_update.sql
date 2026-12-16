-- Снимок от 16.12.2026. Триггерная: owner_id собаки неизменен, owner_name меняет только создатель.
CREATE OR REPLACE FUNCTION public.dogs_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NOT NULL THEN            -- service_role / SQL-редактор не трогаем
    NEW.owner_id := OLD.owner_id;
    IF auth.uid() IS DISTINCT FROM OLD.owner_id THEN
      NEW.owner_name := OLD.owner_name;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
