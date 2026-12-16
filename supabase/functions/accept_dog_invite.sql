-- Снимок от 16.12.2026 (совладельцы собаки, заход 2). Принять приглашение; по желанию влить свою карточку той же собаки в общую (одной транзакцией).
-- Гранты: REVOKE PUBLIC, anon; GRANT authenticated, service_role.
CREATE OR REPLACE FUNCTION public.accept_dog_invite(
  p_code text, p_merge_dog uuid DEFAULT NULL, p_keep_mine boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uid      uuid := auth.uid();
  v_inv    dog_invites%ROWTYPE;
  v_target uuid;
  v_moved  integer := 0;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'PT401', MESSAGE = 'not_authenticated';
  END IF;
  IF NOT public.rpc_rate_limit('accept_dog_invite', 10, interval '1 minute') THEN
    RAISE EXCEPTION USING ERRCODE = 'PT429', MESSAGE = 'rpc_rate_limit';
  END IF;

  SELECT * INTO v_inv FROM dog_invites i
  WHERE i.code = p_code AND i.used_at IS NULL AND i.expires_at > now()
  FOR UPDATE;
  IF NOT FOUND OR public.is_blocked(v_inv.created_by) THEN
    RAISE EXCEPTION USING ERRCODE = 'PT404', MESSAGE = 'invite_gone';
  END IF;
  v_target := v_inv.dog_id;

  IF EXISTS (SELECT 1 FROM dog_members m WHERE m.dog_id = v_target AND m.user_id = uid) THEN
    RETURN jsonb_build_object('status', 'member', 'dog_id', v_target);
  END IF;
  IF (SELECT count(*) FROM dog_members m WHERE m.dog_id = v_target) >= 6 THEN
    RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'dog_full';
  END IF;

  -- Сначала доступ, потом объединение: триггер active_walks_guard_dog обнулил бы
  -- dog_id идущей прогулки, если бы я ещё не был в списке общей собаки.
  INSERT INTO dog_members (dog_id, user_id, via) VALUES (v_target, uid, 'invite');

  IF p_merge_dog IS NOT NULL THEN
    IF p_merge_dog = v_target THEN
      RAISE EXCEPTION USING ERRCODE = 'PT422', MESSAGE = 'merge_same_dog';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM dogs d WHERE d.id = p_merge_dog AND d.owner_id = uid) THEN
      RAISE EXCEPTION USING ERRCODE = 'PT403', MESSAGE = 'merge_not_creator';
    END IF;
    IF (SELECT count(*) FROM dog_members m WHERE m.dog_id = p_merge_dog) <> 1 THEN
      RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'merge_dog_shared';
    END IF;

    IF p_keep_mine THEN
      UPDATE dogs t SET
        name = s.name, breed = s.breed, birth_date = s.birth_date,
        birth_date_approx = s.birth_date_approx, age = s.age, weight = s.weight,
        gender = s.gender, neutered = s.neutered, sociability = s.sociability,
        traits = s.traits, icon = s.icon, photo_url = s.photo_url
      FROM dogs s
      WHERE t.id = v_target AND s.id = p_merge_dog;
    END IF;

    UPDATE walk_history SET dog_id = v_target WHERE dog_id = p_merge_dog;
    GET DIAGNOSTICS v_moved = ROW_COUNT;
    UPDATE active_walks SET dog_id = v_target WHERE dog_id = p_merge_dog;
    DELETE FROM dogs WHERE id = p_merge_dog;   -- её строка dog_members уходит каскадом
  END IF;

  UPDATE dog_invites SET used_by = uid, used_at = now() WHERE code = v_inv.code;

  RETURN jsonb_build_object('status', 'ok', 'dog_id', v_target, 'merged_walks', v_moved);
END;
$function$;
