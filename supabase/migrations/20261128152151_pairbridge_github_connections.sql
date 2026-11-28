create schema pairbridge_private;
revoke all on schema pairbridge_private from public;
grant usage on schema pairbridge_private to authenticated;

create table public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  github_id text not null unique check (github_id ~ '^[0-9]+$'),
  username text not null check (username ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,38}$'),
  avatar_url text not null,
  discoverable boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index profiles_username_ci on public.profiles (lower(username) text_pattern_ops);

create table public.session_requests (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references public.profiles(user_id) on delete cascade,
  recipient_id uuid not null references public.profiles(user_id) on delete cascade,
  pair_low uuid generated always as (least(requester_id,recipient_id)) stored,
  pair_high uuid generated always as (greatest(requester_id,recipient_id)) stored,
  status text not null default 'pending' check (status in ('pending','accepted','declined','cancelled','expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '10 minutes'),
  responded_at timestamptz,
  started_at timestamptz,
  check (requester_id <> recipient_id),
  check ((status = 'pending') = (responded_at is null)),
  check (started_at is null or status = 'accepted')
);
create unique index session_requests_active_pair on public.session_requests(pair_low,pair_high)
  where status in ('pending','accepted') and started_at is null;
create index requests_sender on public.session_requests(requester_id,created_at desc);
create index requests_recipient on public.session_requests(recipient_id,created_at desc);

create table public.connections (
  user_low uuid not null references public.profiles(user_id) on delete cascade,
  user_high uuid not null references public.profiles(user_id) on delete cascade,
  created_at timestamptz not null default now(),
  last_connected_at timestamptz not null default now(),
  primary key (user_low,user_high),
  check (user_low < user_high)
);
create index connections_user_high on public.connections(user_high,last_connected_at desc);

alter table public.profiles enable row level security;
alter table public.session_requests enable row level security;
alter table public.connections enable row level security;
revoke all on public.profiles, public.session_requests, public.connections from public, anon, authenticated;
grant select on public.profiles, public.session_requests, public.connections to authenticated;
create policy own_profile on public.profiles for select to authenticated using (user_id = (select auth.uid()));
create policy participant_requests on public.session_requests for select to authenticated
  using ((select auth.uid()) in (requester_id,recipient_id));
create policy participant_connections on public.connections for select to authenticated
  using ((select auth.uid()) in (user_low,user_high));

create table pairbridge_private.rate_limits (
  user_id uuid not null references auth.users(id) on delete cascade,
  operation text not null,
  window_start timestamptz not null,
  calls integer not null,
  primary key (user_id,operation)
);
alter table pairbridge_private.rate_limits enable row level security;

create function pairbridge_private.require_user() returns uuid
language plpgsql stable set search_path = '' as $$
declare actor uuid := auth.uid();
begin
  if actor is null or (auth.jwt()->>'is_anonymous') = 'true' then
    raise exception 'SIGN_IN_REQUIRED';
  end if;
  return actor;
end;
$$;

create function pairbridge_private.take_rate(actor uuid, operation_name text, max_calls integer) returns void
language plpgsql set search_path = '' as $$
declare call_count integer;
begin
  insert into pairbridge_private.rate_limits as rate values (actor,operation_name,clock_timestamp(),1)
  on conflict (user_id,operation) do update
  set calls = case when rate.window_start <= clock_timestamp() - interval '1 minute' then 1 else rate.calls + 1 end,
      window_start = case when rate.window_start <= clock_timestamp() - interval '1 minute' then clock_timestamp() else rate.window_start end
  returning calls into call_count;
  if call_count > max_calls then raise exception 'RATE_LIMITED'; end if;
end;
$$;

-- auth.identities is written by Supabase Auth from GitHub's verified OAuth profile.
create function pairbridge_private.sync_profile() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := pairbridge_private.require_user(); identity record; profile public.profiles;
begin
  perform pairbridge_private.take_rate(actor,'profile',10);
  select provider_id, identity_data into identity from auth.identities
    where user_id = actor and provider = 'github' order by created_at limit 1;
  if identity.provider_id is null then raise exception 'GITHUB_IDENTITY_REQUIRED'; end if;
  if exists (select from public.profiles where user_id=actor and github_id<>identity.provider_id) then
    raise exception 'GITHUB_IDENTITY_CHANGED';
  end if;
  insert into public.profiles (user_id,github_id,username,avatar_url)
  values (actor,identity.provider_id,
    coalesce(identity.identity_data->>'user_name',identity.identity_data->>'preferred_username'),
    'https://avatars.githubusercontent.com/u/' || identity.provider_id)
  on conflict (user_id) do update set username=excluded.username,avatar_url=excluded.avatar_url,updated_at=now()
  returning * into profile;
  return to_jsonb(profile) - 'github_id';
end;
$$;

create function pairbridge_private.search_profiles(prefix text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := pairbridge_private.require_user();
begin
  perform pairbridge_private.take_rate(actor,'search',30);
  if prefix is null or prefix !~ '^[A-Za-z0-9][A-Za-z0-9-]{1,38}$' then raise exception 'INVALID_USERNAME'; end if;
  return coalesce((select jsonb_agg(to_jsonb(result)) from (
    select user_id,username,avatar_url from public.profiles
    where discoverable and user_id <> actor and lower(username) like lower(prefix) || '%'
    order by (lower(username)=lower(prefix)) desc,lower(username) limit 20
  ) result), '[]'::jsonb);
end;
$$;

create function pairbridge_private.send_request(target uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := pairbridge_private.require_user(); request public.session_requests;
begin
  if target is null or target=actor then raise exception 'INVALID_RECIPIENT'; end if;
  perform pairbridge_private.take_rate(actor,'send',10);
  if not exists (select from public.profiles where user_id=actor) then raise exception 'GITHUB_IDENTITY_REQUIRED'; end if;
  if not exists (select from public.profiles where user_id=target and discoverable) then raise exception 'PROFILE_UNAVAILABLE'; end if;
  perform pg_advisory_xact_lock(hashtextextended(least(actor,target)::text || greatest(actor,target)::text, 18101));
  update public.session_requests set status='expired', responded_at=coalesce(responded_at,now())
    where pair_low=least(actor,target) and pair_high=greatest(actor,target)
      and status in ('pending','accepted') and started_at is null and expires_at<=now();
  select * into request from public.session_requests
    where pair_low=least(actor,target) and pair_high=greatest(actor,target)
      and status in ('pending','accepted') and started_at is null;
  if found then return jsonb_build_object('id',request.id,'status',request.status,'duplicate',true); end if;
  insert into public.session_requests(requester_id,recipient_id) values (actor,target) returning * into request;
  return jsonb_build_object('id',request.id,'status',request.status,'duplicate',false);
end;
$$;

create function pairbridge_private.respond_request(request_id uuid, decision text) returns text
language plpgsql security definer set search_path = '' as $$
declare actor uuid := pairbridge_private.require_user(); request public.session_requests;
begin
  select * into request from public.session_requests where id=request_id for update;
  if not found or not coalesce(
    (decision='cancelled' and actor=request.requester_id) or
    (decision in ('accepted','declined') and actor=request.recipient_id), false
  ) then raise exception 'REQUEST_UNAVAILABLE'; end if;
  if request.status <> 'pending' then return request.status; end if;
  if request.expires_at <= now() then
    update public.session_requests set status='expired',responded_at=now() where id=request_id;
    return 'expired';
  end if;
  update public.session_requests set status=decision,responded_at=now(),
    expires_at=case when decision='accepted' then now() + interval '10 minutes' else expires_at end
    where id=request_id;
  if decision='accepted' then
    insert into public.connections(user_low,user_high) values (request.pair_low,request.pair_high)
      on conflict (user_low,user_high) do update set last_connected_at=now();
  end if;
  return decision;
end;
$$;

create table pairbridge_private.presence (
  user_id uuid primary key references public.profiles(user_id) on delete cascade,
  seen_at timestamptz not null
);
alter table pairbridge_private.presence enable row level security;

create function pairbridge_private.heartbeat() returns void
language plpgsql security definer set search_path = '' as $$
declare actor uuid := pairbridge_private.require_user();
begin
  perform pairbridge_private.take_rate(actor,'presence',12);
  insert into pairbridge_private.presence values (actor,now())
    on conflict (user_id) do update set seen_at=excluded.seen_at;
end;
$$;

create function pairbridge_private.activity() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := pairbridge_private.require_user();
begin
  return jsonb_build_object(
    'requests', coalesce((select jsonb_agg(to_jsonb(item) order by item.created_at desc) from (
      select r.id,r.requester_id,r.recipient_id,r.created_at,r.expires_at,r.started_at,
        case when r.started_at is null and r.expires_at<=now() and r.status in ('pending','accepted')
          then 'expired' else r.status end as status,
        case when p.discoverable then p.username end as username,
        exists (select from pairbridge_private.presence v where v.user_id=p.user_id and v.seen_at>now()-interval '50 seconds') as peer_online
      from public.session_requests r join public.profiles p
        on p.user_id=case when r.requester_id=actor then r.recipient_id else r.requester_id end
      where actor in (r.requester_id,r.recipient_id)
      order by (r.status in ('pending','accepted') and r.started_at is null and r.expires_at>now()) desc,
        r.created_at desc limit 50
    ) item), '[]'::jsonb),
    'connections', coalesce((select jsonb_agg(to_jsonb(item) order by item.last_connected_at desc) from (
      select p.user_id,case when p.discoverable then p.username end as username,c.last_connected_at
      from public.connections c join public.profiles p on p.user_id=case when c.user_low=actor then c.user_high else c.user_low end
      where actor in (c.user_low,c.user_high)
      order by c.last_connected_at desc limit 50
    ) item), '[]'::jsonb)
  );
end;
$$;

create function public.pb_sync_profile() returns jsonb
language sql security invoker set search_path = '' as $$select pairbridge_private.sync_profile()$$;
create function public.pb_search_profiles(prefix text) returns jsonb
language sql security invoker set search_path = '' as $$select pairbridge_private.search_profiles(prefix)$$;
create function public.pb_send_request(target uuid) returns jsonb
language sql security invoker set search_path = '' as $$select pairbridge_private.send_request(target)$$;
create function public.pb_respond_request(request_id uuid, decision text) returns text
language sql security invoker set search_path = '' as $$select pairbridge_private.respond_request(request_id,decision)$$;
create function public.pb_heartbeat() returns void
language sql security invoker set search_path = '' as $$select pairbridge_private.heartbeat()$$;
create function public.pb_activity() returns jsonb
language sql security invoker set search_path = '' as $$select pairbridge_private.activity()$$;

-- The relay submits the verified identities after both sockets explicitly opt in.
-- The row lock makes the accepted request single-use across concurrent processes.
create function public.pb_claim_request(request_id uuid, requester uuid, recipient uuid) returns jsonb
language sql security invoker set search_path = '' as $$
  with claimed as (
    update public.session_requests set started_at=now()
    where id=request_id and requester_id=requester and recipient_id=recipient
      and status='accepted' and started_at is null and expires_at>now()
    returning requester_id,recipient_id,pair_low,pair_high
  ), updated as (
    update public.connections c set last_connected_at=now() from claimed
    where c.user_low=claimed.pair_low and c.user_high=claimed.pair_high
    returning c.user_low
  )
  select jsonb_build_object('requester',a.username,'recipient',b.username)
    from claimed join public.profiles a on a.user_id=claimed.requester_id
    join public.profiles b on b.user_id=claimed.recipient_id;
$$;

revoke execute on all functions in schema pairbridge_private from public, anon, authenticated;
grant execute on function pairbridge_private.sync_profile(),pairbridge_private.search_profiles(text),
  pairbridge_private.send_request(uuid),pairbridge_private.respond_request(uuid,text),pairbridge_private.activity(),pairbridge_private.heartbeat()
  to authenticated;
revoke execute on function public.pb_sync_profile(),public.pb_search_profiles(text),public.pb_send_request(uuid),
  public.pb_respond_request(uuid,text),public.pb_activity(),public.pb_heartbeat(),public.pb_claim_request(uuid,uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.pb_sync_profile(),public.pb_search_profiles(text),public.pb_send_request(uuid),
  public.pb_respond_request(uuid,text),public.pb_activity(),public.pb_heartbeat() to authenticated;
grant select,update on public.session_requests,public.connections to service_role;
grant select on public.profiles to service_role;
grant execute on function public.pb_claim_request(uuid,uuid,uuid) to service_role;
