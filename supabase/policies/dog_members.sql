-- Снимок RLS от 16.12.2026. Список доступа к собаке (совладельцы).
-- Запись клиентом закрыта: строки создают триггер dogs_add_creator_member и
-- серверные функции приглашений (заход 2).
ALTER TABLE public.dog_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dog_members FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.dog_members TO authenticated;

DROP POLICY IF EXISTS dog_members_select ON public.dog_members;
CREATE POLICY dog_members_select ON public.dog_members
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_dog_member(dog_id));
