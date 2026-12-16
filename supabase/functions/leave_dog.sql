-- Снимок от 16.12.2026 (совладельцы собаки, заход 2). Совладелец выходит сам. Создатель выйти не может.
-- Гранты: REVOKE PUBLIC, anon; GRANT authenticated, service_role.
CREATE OR REPLACE FUNCTION public.leave_dog(p_dog uuid)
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
  IF EXISTS (SELECT 1 FROM dogs d WHERE d.id = p_dog AND d.owner_id = uid) THEN
    RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'creator_cannot_leave';
  END IF;
  DELETE FROM dog_members WHERE dog_id = p_dog AND user_id = uid;
END;
$function$;
