-- Снимок от 16.12.2026 (совладельцы собаки, заход 2). Создатель убирает совладельца.
-- Гранты: REVOKE PUBLIC, anon; GRANT authenticated, service_role.
CREATE OR REPLACE FUNCTION public.remove_dog_member(p_dog uuid, p_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE uid uuid := auth.uid();
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'PT401', MESSAGE = 'not_authenticated';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM dogs d WHERE d.id = p_dog AND d.owner_id = uid) THEN
    RAISE EXCEPTION USING ERRCODE = 'PT403', MESSAGE = 'not_dog_creator';
  END IF;
  IF p_user = uid THEN
    RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'creator_cannot_leave';
  END IF;
  DELETE FROM dog_members WHERE dog_id = p_dog AND user_id = p_user;
END;
$function$;
