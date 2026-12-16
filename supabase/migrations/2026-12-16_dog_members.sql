-- Совладельцы собаки, заход 1 (16.12.2026): список доступа к собаке.
-- Снаружи ничего не меняется: в dog_members попадают только нынешние владельцы,
-- приглашений ещё нет. dogs.owner_id ОСТАЁТСЯ (= создатель): на нём держатся
-- старые сборки приложения и право удалять собаку.

-- 1) Таблица «кто имеет доступ к собаке».
CREATE TABLE IF NOT EXISTS public.dog_members (
  dog_id   uuid NOT NULL REFERENCES public.dogs(id)     ON DELETE CASCADE,
  user_id  uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  via      text NOT NULL DEFAULT 'creator',
  added_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dog_members_pkey PRIMARY KEY (dog_id, user_id),
  CONSTRAINT dog_members_via_check CHECK (via = ANY (ARRAY['creator'::text, 'invite'::text]))
);
CREATE INDEX IF NOT EXISTS dog_members_user_idx ON public.dog_members (user_id);

ALTER TABLE public.dog_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dog_members FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.dog_members TO authenticated;   -- запись — только серверными функциями

-- 2) «Я в списке этой собаки?» — SECURITY DEFINER, чтобы политики dogs и
--    dog_members не уходили в рекурсию (как is_blocked).
CREATE OR REPLACE FUNCTION public.is_dog_member(p_dog uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM dog_members m
    WHERE m.dog_id = p_dog AND m.user_id = auth.uid()
  );
$function$;
REVOKE ALL ON FUNCTION public.is_dog_member(uuid) FROM PUBLIC;
-- anon тоже: политика dogs написана для роли public, гость без входа должен
-- получать «нет», а не ошибку прав на функцию.
GRANT EXECUTE ON FUNCTION public.is_dog_member(uuid) TO anon, authenticated, service_role;

DROP POLICY IF EXISTS dog_members_select ON public.dog_members;
CREATE POLICY dog_members_select ON public.dog_members
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_dog_member(dog_id));

-- 3) Новая собака → создатель сразу в списке (работает и для старых сборок,
--    которые про dog_members не знают).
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

DROP TRIGGER IF EXISTS dogs_add_creator_member ON public.dogs;
CREATE TRIGGER dogs_add_creator_member
  AFTER INSERT ON public.dogs
  FOR EACH ROW EXECUTE FUNCTION public.dogs_add_creator_member();

-- 4) Создателя собаки нельзя подменить. Раньше это держала сама политика
--    (owner_id = auth.uid() и для новой строки); теперь править собаку смогут
--    и совладельцы, поэтому owner_id замораживается триггером. Имя владельца
--    (owner_name) меняет только создатель. Молча сохраняем старое, а не падаем:
--    старые сборки шлют owner_id/owner_name в каждом сохранении.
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

DROP TRIGGER IF EXISTS dogs_guard_update ON public.dogs;
CREATE TRIGGER dogs_guard_update
  BEFORE UPDATE ON public.dogs
  FOR EACH ROW EXECUTE FUNCTION public.dogs_guard_update();

-- 5) Нынешние владельцы → в список (21 строка на 16.12.2026).
INSERT INTO public.dog_members (dog_id, user_id, via, added_at)
SELECT d.id, d.owner_id, 'creator', d.created_at
FROM public.dogs d
ON CONFLICT DO NOTHING;

-- 6) Политики dogs: читать и править — все из списка; создавать и удалять —
--    как раньше (только создатель).
ALTER POLICY "dogs: owner read" ON public.dogs
  USING (auth.uid() = owner_id OR public.is_dog_member(id));
ALTER POLICY "dogs: owner update" ON public.dogs
  USING (auth.uid() = owner_id OR public.is_dog_member(id))
  WITH CHECK (auth.uid() = owner_id OR public.is_dog_member(id));

-- 7) Четыре функции ищут собаку человека по списку доступа, а не по owner_id.
--    Правка делается над ЖИВЫМ определением (а не над снимком из репозитория),
--    чтобы не затереть возможное расхождение; права на функции сохраняются.
DO $do$
DECLARE
  r record;
  d text;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.get_friend_profile(uuid)',
       'from dogs d where d.owner_id = p.id',
       'from dogs d where exists (select 1 from dog_members m where m.dog_id = d.id and m.user_id = p.id)'),
      ('public.get_park_presence(uuid)',
       'WHERE dg.owner_id = cl.user_id',
       'WHERE EXISTS (SELECT 1 FROM dog_members m WHERE m.dog_id = dg.id AND m.user_id = cl.user_id)'),
      ('public.get_user_previews(uuid[])',
       'where dg.owner_id = p.id order by',
       'where exists (select 1 from dog_members m where m.dog_id = dg.id and m.user_id = p.id) order by'),
      ('public.push_claim_friend_walk(uuid)',
       'from dogs d where d.owner_id = p_actor',
       'from dogs d where exists (select 1 from dog_members m where m.dog_id = d.id and m.user_id = p_actor)')
    ) AS t(fn, old_txt, new_txt)
  LOOP
    d := pg_get_functiondef(r.fn::regprocedure);
    IF position(r.old_txt IN d) = 0 THEN
      RAISE EXCEPTION 'dog_members migration: expected text not found in %', r.fn;
    END IF;
    EXECUTE replace(d, r.old_txt, r.new_txt);
  END LOOP;
END
$do$;
