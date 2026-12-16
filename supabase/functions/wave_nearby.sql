-- Снимок от 2026-12-05. «Помахать лапой» — заявка в друзья скрытым соседям
-- (серая лапка «ещё N рядом» в NearbyDogsSheet). Применено в живой БД миграцией
-- wave_nearby (2026-12-05).
--
-- Зачем отдельная RPC, а не обычный INSERT в friendships: клиент НЕ знает id
-- скрытых людей (visibility='friends', не друг) и знать не должен. Функция сама
-- находит их рядом и кладёт им pending-заявку от вызывающего. Наружу уходит
-- только число отправленных заявок.
--
-- Правила:
--   • только во время СВОЕЙ прогулки: место берётся из active_walks вызывающего
--     (свежее 30 мин), а не из аргументов — координаты не подделать ('PT409',
--     если прогулки нет);
--   • цели — только visibility='friends' (те, кто в счётчике лапки); 'everyone'
--     и так видны с кнопкой «+ Добавить», режим «никто» строки в active_walks не
--     пишет вовсе;
--   • расстояние 2 км по координатам цели, округлённым к сетке ~500 м — ровно
--     как в get_hidden_walks_count, чтобы кнопка не локализовала точнее счётчика;
--   • пропускаются: заблокированные (в обе стороны, is_blocked), любая уже
--     существующая строка friendships в любую сторону, и те, кому вызывающий уже
--     махал за последние 30 дней (журнал nearby_waves) — отклонённую заявку
--     (DELETE строки) нельзя тут же повторить;
--   • не больше 5 адресатов за вызов, не больше 3 вызовов за 24 часа
--     (rpc_rate_limit, bucket 'wave_nearby'; при превышении 'PT429').
--
-- Заявка помечается friendships.via = 'wave' — получателю показываем «гуляли
-- рядом». Оговорка v1: отправитель видит свою pending-строку (RLS
-- friendships_select) и, значит, id адресата; имя/собаку по id получить нельзя
-- (get_user_previews отдаёт pending-превью только адресату).
--
-- SECURITY DEFINER: читает чужие active_walks и пишет friendships/nearby_waves в
-- обход RLS. Гранты: REVOKE PUBLIC/anon, GRANT authenticated.

-- friendships.via — откуда заявка. NULL = старые строки / не указано.
ALTER TABLE public.friendships ADD COLUMN IF NOT EXISTS via text;
ALTER TABLE public.friendships DROP CONSTRAINT IF EXISTS friendships_via_check;
ALTER TABLE public.friendships ADD CONSTRAINT friendships_via_check
  CHECK (via IS NULL OR via IN ('link', 'nearby', 'wave'));

-- Журнал «кто кому махал». Закрыт для клиента: RLS без политик + REVOKE.
CREATE TABLE IF NOT EXISTS public.nearby_waves (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  from_user  uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  to_user    uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS nearby_waves_from_to_idx ON public.nearby_waves (from_user, to_user, created_at DESC);
CREATE INDEX IF NOT EXISTS nearby_waves_to_idx ON public.nearby_waves (to_user);
ALTER TABLE public.nearby_waves ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.nearby_waves FROM anon, authenticated, public;

CREATE OR REPLACE FUNCTION public.wave_nearby()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uid    uuid := auth.uid();
  my_lat double precision;
  my_lng double precision;
  sent   integer := 0;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'PT401', MESSAGE = 'not_authenticated';
  END IF;

  SELECT aw.lat, aw.lng INTO my_lat, my_lng
  FROM active_walks aw
  WHERE aw.user_id = uid
    AND aw.updated_at > now() - interval '30 minutes';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'no_active_walk',
      HINT = 'wave_nearby works only during your own walk';
  END IF;

  IF NOT public.rpc_rate_limit('wave_nearby', 3, interval '24 hours') THEN
    RAISE EXCEPTION USING ERRCODE = 'PT429', MESSAGE = 'rpc_rate_limit',
      DETAIL = 'wave_nearby called too often',
      HINT = 'Too many requests, slow down';
  END IF;

  WITH targets AS (
    SELECT aw.user_id
    FROM active_walks aw
    WHERE aw.updated_at > now() - interval '30 minutes'
      AND aw.user_id <> uid
      AND aw.visibility = 'friends'
      AND NOT public.is_blocked(aw.user_id)
      AND NOT EXISTS (
        SELECT 1 FROM friendships f
        WHERE (f.requester_id = uid AND f.addressee_id = aw.user_id)
           OR (f.addressee_id = uid AND f.requester_id = aw.user_id)
      )
      AND NOT EXISTS (
        SELECT 1 FROM nearby_waves w
        WHERE w.from_user = uid AND w.to_user = aw.user_id
          AND w.created_at > now() - interval '30 days'
      )
      AND (
        6371 * 2 * asin(sqrt(
          power(sin(radians(round((aw.lat / 0.0045))::double precision * 0.0045 - my_lat) / 2), 2) +
          cos(radians(my_lat)) * cos(radians(round((aw.lat / 0.0045))::double precision * 0.0045)) *
          power(sin(radians(round((aw.lng / 0.0045))::double precision * 0.0045 - my_lng) / 2), 2)
        ))
      ) <= 2
    ORDER BY aw.updated_at DESC
    LIMIT 5
  ),
  logged AS (
    INSERT INTO nearby_waves (from_user, to_user)
    SELECT uid, t.user_id FROM targets t
    RETURNING to_user
  ),
  ins AS (
    INSERT INTO friendships (requester_id, addressee_id, status, via)
    SELECT uid, l.to_user, 'pending', 'wave' FROM logged l
    ON CONFLICT (requester_id, addressee_id) DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::integer INTO sent FROM ins;

  RETURN sent;
END;
$function$;

REVOKE ALL ON FUNCTION public.wave_nearby() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.wave_nearby() FROM anon;
GRANT EXECUTE ON FUNCTION public.wave_nearby() TO authenticated;
