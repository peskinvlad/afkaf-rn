-- Снимок от 16.12.2026 (совладельцы собаки, заход 2). Создать приглашение в совладельцы (только создатель собаки). Код 16 hex, 7 дней, одноразовый.
-- Гранты: REVOKE PUBLIC, anon; GRANT authenticated, service_role.
CREATE OR REPLACE FUNCTION public.create_dog_invite(p_dog uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uid    uuid := auth.uid();
  v_code text;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'PT401', MESSAGE = 'not_authenticated';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM dogs d WHERE d.id = p_dog AND d.owner_id = uid) THEN
    RAISE EXCEPTION USING ERRCODE = 'PT403', MESSAGE = 'not_dog_creator';
  END IF;
  IF NOT public.rpc_rate_limit('create_dog_invite', 10, interval '1 day') THEN
    RAISE EXCEPTION USING ERRCODE = 'PT429', MESSAGE = 'rpc_rate_limit';
  END IF;
  IF (SELECT count(*) FROM dog_members m WHERE m.dog_id = p_dog) >= 6 THEN
    RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'dog_full';
  END IF;

  v_code := left(replace(gen_random_uuid()::text, '-', ''), 16);
  INSERT INTO dog_invites (code, dog_id, created_by, expires_at)
  VALUES (v_code, p_dog, uid, now() + interval '7 days');
  RETURN v_code;
END;
$function$;
