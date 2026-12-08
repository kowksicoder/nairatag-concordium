-- Durable abuse controls for the Concordium Testnet fee sponsor.
-- Only the server-side service role may reserve a sponsorship slot.
create table if not exists public.concordium_sponsor_requests (
  request_id uuid primary key,
  sender_account text not null check (char_length(sender_account) between 20 and 128),
  requester_hash text not null check (requester_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);

create index if not exists concordium_sponsor_requests_created_at_idx
  on public.concordium_sponsor_requests (created_at desc);
create index if not exists concordium_sponsor_requests_sender_created_idx
  on public.concordium_sponsor_requests (sender_account, created_at desc);
create index if not exists concordium_sponsor_requests_ip_created_idx
  on public.concordium_sponsor_requests (requester_hash, created_at desc);

alter table public.concordium_sponsor_requests enable row level security;
revoke all on table public.concordium_sponsor_requests from public, anon, authenticated;

create or replace function public.concordium_reserve_sponsor_slot(
  p_request_id uuid,
  p_sender_account text,
  p_requester_hash text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := clock_timestamp();
begin
  if p_request_id is null
     or p_sender_account is null
     or char_length(p_sender_account) < 20
     or char_length(p_sender_account) > 128
     or p_requester_hash is null
     or p_requester_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid sponsor reservation';
  end if;

  -- Serialize each policy bucket so concurrent requests cannot bypass limits.
  perform pg_advisory_xact_lock(hashtextextended('concordium-sponsor:sender:' || p_sender_account, 0));
  perform pg_advisory_xact_lock(hashtextextended('concordium-sponsor:ip:' || p_requester_hash, 0));
  perform pg_advisory_xact_lock(hashtextextended('concordium-sponsor:global', 0));

  delete from public.concordium_sponsor_requests
   where created_at < v_now - interval '7 days';

  if exists (
    select 1 from public.concordium_sponsor_requests
     where request_id = p_request_id
  ) then
    return false;
  end if;

  if (select count(*) from public.concordium_sponsor_requests
       where sender_account = p_sender_account
         and created_at >= v_now - interval '1 hour') >= 5 then
    return false;
  end if;

  if (select count(*) from public.concordium_sponsor_requests
       where requester_hash = p_requester_hash
         and created_at >= v_now - interval '1 hour') >= 15 then
    return false;
  end if;

  if (select count(*) from public.concordium_sponsor_requests
       where created_at >= v_now - interval '1 hour') >= 200 then
    return false;
  end if;

  insert into public.concordium_sponsor_requests (request_id, sender_account, requester_hash, created_at)
  values (p_request_id, p_sender_account, p_requester_hash, v_now);

  return true;
end;
$$;

revoke all on function public.concordium_reserve_sponsor_slot(uuid, text, text) from public, anon, authenticated;
grant execute on function public.concordium_reserve_sponsor_slot(uuid, text, text) to service_role;
