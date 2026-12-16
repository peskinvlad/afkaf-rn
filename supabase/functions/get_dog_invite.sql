-- Снимок от 16.12.2026 (совладельцы собаки, заход 2). Предпросмотр приглашения перед принятием. Неизвестный/истёкший/использованный код и блокировка → одинаковый ответ gone.
-- Гранты: REVOKE PUBLIC, anon; GRANT authenticated, service_role.
CREATE OR REPLACE FUNCTION public.get_dog_invite(p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uid   uuid := auth.uid();
  v_inv dog_invites%ROWTYPE;
  v_dog dogs%ROWTYPE;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'PT401', MESSAGE = 'not_authenticated';
  END IF;
  IF NOT public.rpc_rate_limit('get_dog_invite', 30, interval '1 minute') THEN
    RAISE EXCEPTION USING ERRCODE = 'PT429', MESSAGE = 'rpc_rate_limit';
  END IF;

  SELECT * INTO v_inv FROM dog_invites i
  WHERE i.code = p_code AND i.used_at IS NULL AND i.expires_at > now();
  IF NOT FOUND OR public.is_blocked(v_inv.created_by) THEN
    RETURN jsonb_build_object('status', 'gone');
  END IF;

  SELECT * INTO v_dog FROM dogs d WHERE d.id = v_inv.dog_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'gone');
  END IF;

  IF EXISTS (SELECT 1 FROM dog_members m WHERE m.dog_id = v_dog.id AND m.user_id = uid) THEN
    RETURN jsonb_build_object('status', 'member', 'dog_id', v_dog.id);
  END IF;

  RETURN jsonb_build_object(
    'status', 'ok',
    'dog', jsonb_build_object(
      'id', v_dog.id, 'name', v_dog.name, 'breed', v_dog.breed,
      'icon', v_dog.icon, 'photo_url', v_dog.photo_url
    ),
    'inviter_name', (SELECT nullif(split_part(btrim(p.display_name), ' ', 1), '')
                     FROM profiles p WHERE p.id = v_inv.created_by)
  );
END;
$function$;
