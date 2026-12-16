-- Совладельцы собаки, заход 2 (16.12.2026): приглашения, объединение карточек,
-- общий список прогулок, пуш совладельцам. Опирается на dog_members (заход 1).
--
-- Правила (решения владельца 16.12.2026):
--   * приглашает и убирает других — только создатель (dogs.owner_id);
--     совладелец может только выйти сам;
--   * чужие прогулки по общей собаке видны БЕЗ маршрута (path не отдаётся);
--   * пуш совладельцам — с выключателем (push_tokens.co_walk), «Не сообщать»
--     на старте прогулки действует и на них;
--   * объединить свою карточку с общей может только её создатель и только пока
--     он в ней единственный.

-- ── 1) Приглашения ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.dog_invites (
  code       text        NOT NULL,
  dog_id     uuid        NOT NULL REFERENCES public.dogs(id)     ON DELETE CASCADE,
  created_by uuid        NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_by    uuid        NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  used_at    timestamptz NULL,
  CONSTRAINT dog_invites_pkey PRIMARY KEY (code)
);
CREATE INDEX IF NOT EXISTS dog_invites_dog_idx ON public.dog_invites (dog_id);
ALTER TABLE public.dog_invites ENABLE ROW LEVEL SECURITY;
-- Политик нет: клиент работает только через функции ниже.
REVOKE ALL ON public.dog_invites FROM PUBLIC, anon, authenticated;

-- Выключатель пуша «совладелец вышел гулять» (по умолчанию включён).
ALTER TABLE public.push_tokens ADD COLUMN IF NOT EXISTS co_walk boolean NOT NULL DEFAULT true;

-- ── 2) Создать приглашение (только создатель собаки) ────────────────────────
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

-- ── 3) Посмотреть приглашение перед принятием ───────────────────────────────
-- Неизвестный / истёкший / использованный код и блокировка отвечают одинаково
-- ('gone'), чтобы по ответу нельзя было перебирать коды.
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

-- ── 4) Принять приглашение (и, по желанию, объединить свою карточку) ────────
-- p_merge_dog  — моя карточка той же собаки, которую надо влить в общую;
-- p_keep_mine  — true: данные карточки (имя, порода, фото…) берутся из моей.
-- Всё одной транзакцией: либо прошло целиком, либо ничего не изменилось.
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

-- ── 5) Выйти / убрать совладельца ───────────────────────────────────────────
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

-- ── 6) Кто владеет собакой (имена — только первое слово) ────────────────────
CREATE OR REPLACE FUNCTION public.get_dog_members(p_dog uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'user_id',    m.user_id,
           'name',       nullif(split_part(btrim(p.display_name), ' ', 1), ''),
           'is_creator', (m.user_id = d.owner_id),
           'is_me',      (m.user_id = auth.uid())
         ) ORDER BY (m.user_id = d.owner_id) DESC, m.added_at ASC), '[]'::jsonb)
  FROM dog_members m
  JOIN dogs d ON d.id = m.dog_id
  LEFT JOIN profiles p ON p.id = m.user_id
  WHERE m.dog_id = p_dog
    AND public.is_dog_member(p_dog);
$function$;

-- ── 7) Общий список прогулок: мои + прогулки совладельцев с моими собаками ──
-- Маршрут (path) НЕ отдаётся никогда — ни чужой, ни свой.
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

-- Итоги по каждой моей собаке: сколько людей, прогулок и км (км — только
-- засчитанные прогулки, как в профиле).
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

-- ── 8) Прогулку нельзя записать на чужую собаку ─────────────────────────────
-- Политики walk_history / active_walks проверяют только user_id, а dog_id
-- раньше ни на что не влиял. Теперь он попадает в общий список и километраж
-- собаки — поэтому чужой dog_id молча обнуляется.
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

DROP TRIGGER IF EXISTS walk_history_guard_dog ON public.walk_history;
CREATE TRIGGER walk_history_guard_dog
  BEFORE INSERT ON public.walk_history
  FOR EACH ROW EXECUTE FUNCTION public.walk_guard_dog();

DROP TRIGGER IF EXISTS active_walks_guard_dog ON public.active_walks;
CREATE TRIGGER active_walks_guard_dog
  BEFORE INSERT OR UPDATE OF dog_id ON public.active_walks
  FOR EACH ROW EXECUTE FUNCTION public.walk_guard_dog();

-- ── 9) Выключатель пуша совладельцам ────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.set_push_co_walk(p_token text, p_on boolean)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  UPDATE push_tokens SET co_walk = coalesce(p_on, true), updated_at = now()
  WHERE token = p_token AND user_id = auth.uid();
$function$;

-- ── 10) Пуш «на прогулке»: друзьям (как было) + совладельцам этой собаки ────
CREATE OR REPLACE FUNCTION public.push_claim_friend_walk(p_actor uuid)
 RETURNS TABLE(token text, lang text, actor_name text, dog_name text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_hour int;
  v_dog  uuid;
  v_name text;
  v_dog_name text;
begin
  if p_actor is null then return; end if;

  -- тихие часы 23:00–07:00 по Израилю
  v_hour := extract(hour from (now() at time zone 'Asia/Jerusalem'));
  if v_hour >= 23 or v_hour < 7 then return; end if;

  -- прогулка реально идёт и видима (строка есть только вне домашней зоны)
  select aw.dog_id into v_dog
  from active_walks aw
  where aw.user_id = p_actor
    and aw.updated_at > now() - interval '10 minutes'
    and aw.visibility in ('friends', 'everyone')
    and aw.announce;
  if not found then return; end if;

  -- не чаще одного пуша про одного человека за 3 часа (замок — от гонки двух вызовов)
  perform pg_advisory_xact_lock(hashtextextended('push_friend_walk:' || p_actor::text, 0));
  if exists (select 1 from push_log pl
             where pl.actor_id = p_actor and pl.kind = 'friend_walk'
               and pl.sent_at > now() - interval '3 hours') then
    return;
  end if;
  insert into push_log (kind, actor_id) values ('friend_walk', p_actor);

  select nullif(split_part(btrim(p.display_name), ' ', 1), '') into v_name
  from profiles p where p.id = p_actor;

  select nullif(btrim(d.name), '') into v_dog_name
  from dogs d where exists (select 1 from dog_members m where m.dog_id = d.id and m.user_id = p_actor)
  order by (d.id = v_dog) desc nulls last, d.created_at
  limit 1;

  return query
  -- друзья (выключатель friend_walk)
  select t.token, t.lang, v_name, v_dog_name
  from friendships f
  join push_tokens t
    on t.user_id = case when f.requester_id = p_actor then f.addressee_id else f.requester_id end
  where f.status = 'accepted'
    and p_actor in (f.requester_id, f.addressee_id)
    and t.user_id <> p_actor
    and t.friend_walk
    and not exists (select 1 from blocks b
                    where (b.blocker_id = p_actor and b.blocked_id = t.user_id)
                       or (b.blocker_id = t.user_id and b.blocked_id = p_actor))
  union
  -- совладельцы собаки, с которой идёт прогулка (выключатель co_walk);
  -- дружба не нужна; union убирает повтор, если человек и друг, и совладелец
  select t.token, t.lang, v_name, v_dog_name
  from dog_members m
  join push_tokens t on t.user_id = m.user_id
  where v_dog is not null
    and m.dog_id = v_dog
    and m.user_id <> p_actor
    and t.co_walk
    and exists (select 1 from dog_members me where me.dog_id = v_dog and me.user_id = p_actor)
    and not exists (select 1 from blocks b
                    where (b.blocker_id = p_actor and b.blocked_id = t.user_id)
                       or (b.blocker_id = t.user_id and b.blocked_id = p_actor));
end;
$function$;

-- ── 11) Права: всё только для вошедших; триггерная — никому ──────────────────
REVOKE ALL ON FUNCTION public.create_dog_invite(uuid)                 FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_dog_invite(text)                    FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accept_dog_invite(text, uuid, boolean)  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.leave_dog(uuid)                         FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.remove_dog_member(uuid, uuid)           FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_dog_members(uuid)                   FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_dog_walks_feed(integer)             FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_dogs_stats()                     FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_push_co_walk(text, boolean)         FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.walk_guard_dog()                        FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_dog_invite(uuid)                TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_dog_invite(text)                   TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accept_dog_invite(text, uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.leave_dog(uuid)                        TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.remove_dog_member(uuid, uuid)          TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_dog_members(uuid)                  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_dog_walks_feed(integer)            TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_dogs_stats()                    TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_push_co_walk(text, boolean)        TO authenticated, service_role;
