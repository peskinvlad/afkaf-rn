-- Снимок от 16.12.2026 (совладельцы собаки, заход 2). Кому слать пуш «на прогулке»: друзьям (friend_walk) + совладельцам собаки прогулки (co_walk). Только service_role.
-- Гранты: REVOKE PUBLIC, anon, authenticated; вызывает только Edge Function push-friend-walk (service_role).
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
