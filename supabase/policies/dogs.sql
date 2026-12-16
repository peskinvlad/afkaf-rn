-- Снимок RLS от 16.12.2026 (было: 15.07.2026). С 16.12.2026 читать и править собаку
-- могут все из списка доступа dog_members; создавать и удалять — только создатель.
-- Политика "public read for active checkin owners"
-- удалена 15.07.2026 вместе с таблицей checkins (наследие PWA).
ALTER TABLE public.dogs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "dogs: owner read" ON public.dogs;
CREATE POLICY "dogs: owner read" ON public.dogs
  FOR SELECT USING (auth.uid() = owner_id OR public.is_dog_member(id));

DROP POLICY IF EXISTS "dogs: owner insert" ON public.dogs;
CREATE POLICY "dogs: owner insert" ON public.dogs
  FOR INSERT WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "dogs: owner update" ON public.dogs;
CREATE POLICY "dogs: owner update" ON public.dogs
  FOR UPDATE USING (auth.uid() = owner_id OR public.is_dog_member(id))
  WITH CHECK (auth.uid() = owner_id OR public.is_dog_member(id));
-- owner_id при правке не меняется никем: триггер dogs_guard_update.

DROP POLICY IF EXISTS "dogs: owner delete" ON public.dogs;
CREATE POLICY "dogs: owner delete" ON public.dogs
  FOR DELETE USING (auth.uid() = owner_id);
