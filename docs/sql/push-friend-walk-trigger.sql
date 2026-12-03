-- НЕ ПРИМЕНЕНО (03.12.2026): шаг 5 docs/SERVER-PUSH-PLAN.md — функция отбора получателей
-- + триггер на новую строку active_walks. Перед включением: в Vault должен лежать
-- секрет push_fn_key (публичный anon-ключ проекта) — им триггер зовёт функцию отправки.
-- После применения — перенести в supabase/functions/*.sql и supabase/triggers.sql.

create extension if not exists pg_net with schema extensions;

create function public.push_claim_friend_walk(p_actor uuid)
returns table(token text, lang text, actor_name text, dog_name text)
language plpgsql security definer set search_path to 'public' as $function$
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
    and aw.visibility in ('friends', 'everyone');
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
  from dogs d where d.owner_id = p_actor
  order by (d.id = v_dog) desc nulls last, d.created_at
  limit 1;

  return query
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
                       or (b.blocker_id = t.user_id and b.blocked_id = p_actor));
end;
$function$;

revoke all on function public.push_claim_friend_walk(uuid) from public, anon, authenticated;
grant execute on function public.push_claim_friend_walk(uuid) to service_role;

create function public.active_walks_notify_friends()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare
  v_key text;
begin
  -- Пуш — побочное дело: что бы тут ни сломалось, прогулка должна записаться.
  begin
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

revoke all on function public.active_walks_notify_friends() from public, anon, authenticated;

create trigger active_walks_notify_friends
  after insert on public.active_walks
  for each row execute function public.active_walks_notify_friends();
