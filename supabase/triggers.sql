-- Снимок пользовательских триггеров от 15.07.2026 (information_schema.triggers).
-- Системные триггеры realtime/storage не фиксируются.
-- Дубль trigger_extend_marker_expiry (INSERT OR UPDATE) снесён 15.07.2026.

DROP TRIGGER IF EXISTS trg_extend_marker_expiry ON public.marker_votes;
CREATE TRIGGER trg_extend_marker_expiry
  AFTER INSERT ON public.marker_votes
  FOR EACH ROW EXECUTE FUNCTION public.extend_marker_expiry();

DROP TRIGGER IF EXISTS trg_friendships_set_updated_at ON public.friendships;
CREATE TRIGGER trg_friendships_set_updated_at
  BEFORE UPDATE ON public.friendships
  FOR EACH ROW EXECUTE FUNCTION public.friendships_set_updated_at();

-- Добавлен 2026-09-14 (docs/sql/friendships-guard.sql). Пинит иммутабельность
-- requester_id/addressee_id при UPDATE (функция — functions/friendships_guard_update.sql).
DROP TRIGGER IF EXISTS friendships_guard_update ON public.friendships;
CREATE TRIGGER friendships_guard_update
  BEFORE UPDATE ON public.friendships
  FOR EACH ROW EXECUTE FUNCTION public.friendships_guard_update();

-- Добавлен 2026-09-13. Rate-limit + серверные created_at/expires_at на вставке
-- меток пользователями приложения (функция — functions/markers_guard_insert.sql).
-- Тело функции обновлено 2026-09-15: добавлен infra-guard (water/park/dog_park
-- только под service_role/SQL, иначе PT403). Сам триггер не менялся.
DROP TRIGGER IF EXISTS markers_guard_insert ON public.markers;
CREATE TRIGGER markers_guard_insert
  BEFORE INSERT ON public.markers
  FOR EACH ROW EXECUTE FUNCTION public.markers_guard_insert();

-- Добавлен 2026-11-14 (fix/security-1). Сервер форсит status='open' и
-- created_at=now() на вставке жалобы (функция — functions/reports_force_defaults.sql).
DROP TRIGGER IF EXISTS reports_force_defaults ON public.reports;
CREATE TRIGGER reports_force_defaults
  BEFORE INSERT ON public.reports
  FOR EACH ROW EXECUTE FUNCTION public.reports_force_defaults();

-- auth.users — чужая схема, пересоздание может требовать прав supabase_admin.
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- EVENT TRIGGER: страж RLS (снимок pg_event_trigger от 15.07.2026).
-- Автовключение RLS на каждой новой таблице в public — причина rowsecurity=true везде.
-- Системные event triggers Supabase (pgrst_*, issue_*) не фиксируются.
DROP EVENT TRIGGER IF EXISTS ensure_rls;
CREATE EVENT TRIGGER ensure_rls
  ON ddl_command_end
  WHEN TAG IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
  EXECUTE FUNCTION public.rls_auto_enable();

-- Добавлен 2026-12-03 (серверные пуши, docs/SERVER-PUSH-PLAN.md). Новая строка
-- прогулки → пуш друзьям «друг на прогулке» (функция —
-- functions/active_walks_notify_friends.sql). Только INSERT: upsert существующей
-- строки — это UPDATE и триггер не будит.
DROP TRIGGER IF EXISTS active_walks_notify_friends ON public.active_walks;
CREATE TRIGGER active_walks_notify_friends
  AFTER INSERT ON public.active_walks
  FOR EACH ROW EXECUTE FUNCTION public.active_walks_notify_friends();

-- Добавлен 2026-12-05. Клиент первую минуту прогулки держит announce = false
-- (баннер «Не сообщать»), затем ставит true — это UPDATE, который и будит пуш.
-- Обычные пинги (announce не меняется) триггер не трогают.
DROP TRIGGER IF EXISTS active_walks_notify_friends_announce ON public.active_walks;
CREATE TRIGGER active_walks_notify_friends_announce
  AFTER UPDATE OF announce ON public.active_walks
  FOR EACH ROW WHEN (NEW.announce AND NOT OLD.announce)
  EXECUTE FUNCTION public.active_walks_notify_friends();

-- dogs (16.12.2026, совладельцы собаки)
DROP TRIGGER IF EXISTS dogs_add_creator_member ON public.dogs;
CREATE TRIGGER dogs_add_creator_member
  AFTER INSERT ON public.dogs
  FOR EACH ROW EXECUTE FUNCTION public.dogs_add_creator_member();

DROP TRIGGER IF EXISTS dogs_guard_update ON public.dogs;
CREATE TRIGGER dogs_guard_update
  BEFORE UPDATE ON public.dogs
  FOR EACH ROW EXECUTE FUNCTION public.dogs_guard_update();

-- Прогулку нельзя записать на чужую собаку (16.12.2026, совладельцы, заход 2)
DROP TRIGGER IF EXISTS walk_history_guard_dog ON public.walk_history;
CREATE TRIGGER walk_history_guard_dog
  BEFORE INSERT ON public.walk_history
  FOR EACH ROW EXECUTE FUNCTION public.walk_guard_dog();

DROP TRIGGER IF EXISTS active_walks_guard_dog ON public.active_walks;
CREATE TRIGGER active_walks_guard_dog
  BEFORE INSERT OR UPDATE OF dog_id ON public.active_walks
  FOR EACH ROW EXECUTE FUNCTION public.walk_guard_dog();
