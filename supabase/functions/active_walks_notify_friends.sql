-- Снимок от 2026-12-03 (feat/push-token, применено). Триггерная функция: новая
-- строка active_walks → через pg_net (расширение включено тем же днём) зовёт
-- Edge-функцию push-friend-walk. Ключ вызова — секрет Vault `push_fn_key`
-- (публичный anon-ключ проекта). Любая ошибка глушится: прогулка важнее пуша.
-- Гранты: REVOKE PUBLIC, anon, authenticated.
-- 2026-12-05: + флаг active_walks.announce («сообщать друзьям о прогулке»,
-- lib/walkAnnounce). Строка с announce = false пуш не будит; когда клиент через
-- минуту (баннер «Не сообщать» не нажат) ставит announce = true, срабатывает
-- второй триггер active_walks_notify_friends_announce (см. triggers.sql).
CREATE OR REPLACE FUNCTION public.active_walks_notify_friends()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare
  v_key text;
begin
  -- Пуш — побочное дело: что бы тут ни сломалось, прогулка должна записаться.
  begin
    if not new.announce then return new; end if;
    if not exists (select 1 from push_tokens) then return new; end if;
    if exists (select 1 from push_log pl
               where pl.actor_id = new.user_id and pl.kind = 'friend_walk'
                 and pl.sent_at > now() - interval '3 hours') then
      return new;
    end if;
    select s.decrypted_secret into v_key from vault.decrypted_secrets s where s.name = 'push_fn_key';
    if v_key is null then return new; end if;
    perform net.http_post(
      url := 'https://ukazhtpqbutmuyixjytx.supabase.co/functions/v1/push-friend-walk',
      body := jsonb_build_object('actor_id', new.user_id),
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
      timeout_milliseconds := 8000
    );
  exception when others then
    null;
  end;
  return new;
end;
$function$;
