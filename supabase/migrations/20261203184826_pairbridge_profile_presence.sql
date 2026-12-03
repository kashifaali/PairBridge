-- Derive online flags from the existing private heartbeat lease so stale clients expire automatically.
create or replace function pairbridge_private.search_profiles(prefix text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := pairbridge_private.require_user();
begin
  perform pairbridge_private.take_rate(actor,'search',30);
  if prefix is null or prefix !~ '^[A-Za-z0-9][A-Za-z0-9-]{1,38}$' then raise exception 'INVALID_USERNAME'; end if;
  return coalesce((select jsonb_agg(to_jsonb(result)) from (
    select p.user_id,p.username,p.avatar_url,
      exists (select from pairbridge_private.presence v where v.user_id=p.user_id and v.seen_at>now()-interval '50 seconds') as online
    from public.profiles p
    where p.discoverable and p.user_id <> actor and lower(p.username) like lower(prefix) || '%'
    order by (lower(username)=lower(prefix)) desc,lower(username) limit 20
  ) result), '[]'::jsonb);
end;
$$;

create or replace function pairbridge_private.activity() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := pairbridge_private.require_user();
begin
  return jsonb_build_object(
    'self_online', exists (select from pairbridge_private.presence v where v.user_id=actor and v.seen_at>now()-interval '50 seconds'),
    'requests', coalesce((select jsonb_agg(to_jsonb(item) order by item.created_at desc) from (
      select r.id,r.requester_id,r.recipient_id,r.created_at,r.expires_at,r.started_at,
        case when r.started_at is null and r.expires_at<=now() and r.status in ('pending','accepted')
          then 'expired' else r.status end as status,
        case when p.discoverable then p.username end as username,
        case when p.discoverable then p.avatar_url end as avatar_url,
        exists (select from pairbridge_private.presence v where v.user_id=p.user_id and v.seen_at>now()-interval '50 seconds') as peer_online
      from public.session_requests r join public.profiles p
        on p.user_id=case when r.requester_id=actor then r.recipient_id else r.requester_id end
      where actor in (r.requester_id,r.recipient_id)
      order by (r.status in ('pending','accepted') and r.started_at is null and r.expires_at>now()) desc,
        r.created_at desc limit 50
    ) item), '[]'::jsonb),
    'connections', coalesce((select jsonb_agg(to_jsonb(item) order by item.last_connected_at desc) from (
      select p.user_id,case when p.discoverable then p.username end as username,
        case when p.discoverable then p.avatar_url end as avatar_url,
        p.discoverable and exists (select from pairbridge_private.presence v where v.user_id=p.user_id and v.seen_at>now()-interval '50 seconds') as online,
        c.last_connected_at
      from public.connections c join public.profiles p on p.user_id=case when c.user_low=actor then c.user_high else c.user_low end
      where actor in (c.user_low,c.user_high)
      order by c.last_connected_at desc limit 50
    ) item), '[]'::jsonb)
  );
end;
$$;
