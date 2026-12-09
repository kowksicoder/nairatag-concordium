BEGIN;

-- Source: app/supabase/migrations/202612090002_concordium_fresh_project_bootstrap.sql
-- Minimal compatibility table for a fresh Concordium-only Supabase project.
-- Canonical NairaTag availability is checked through nairatag.ng/api/claims;
-- this table starts empty and is not the source of account claims.
create table if not exists public.user_claims (
  clean_tag text not null unique,
  wallet_address text not null unique,
  created_at timestamptz not null default now()
);

alter table public.user_claims enable row level security;
revoke all on public.user_claims from public, anon, authenticated;
grant all on public.user_claims to service_role;

comment on table public.user_claims is
  'Empty compatibility table for Concordium claim RPCs in the standalone project. Canonical NairaTag claims remain served by nairatag.ng.';


-- Source: supabase/migrations/202611240001_concordium_tag_link_permits.sql
-- Concordium link-permit audit. The on-chain resolver remains authoritative.
create table if not exists public.concordium_tag_link_permits (
  id uuid primary key default gen_random_uuid(),
  tag text not null check (tag = lower(tag) and tag ~ '^[a-z0-9]+(_?[a-z0-9]+)*$' and length(tag) between 3 and 32),
  identity_id_hash text not null check (identity_id_hash ~ '^[0-9a-f]{64}$'),
  controller_account text not null,
  nonce text not null unique check (nonce ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  signature text not null check (signature ~ '^[0-9a-f]{128}$'),
  status text not null default 'issued' check (status in ('issued', 'submitted', 'confirmed', 'expired', 'rejected')),
  created_at timestamptz not null default now()
);

create index if not exists concordium_tag_link_permits_subject_created_idx
  on public.concordium_tag_link_permits (identity_id_hash, created_at desc);

create index if not exists concordium_tag_link_permits_tag_created_idx
  on public.concordium_tag_link_permits (tag, created_at desc);

alter table public.concordium_tag_link_permits enable row level security;
revoke all on table public.concordium_tag_link_permits from anon, authenticated;
grant all on table public.concordium_tag_link_permits to service_role;

create or replace function public.concordium_record_tag_link_permit(
  p_tag text,
  p_identity_id_hash text,
  p_controller_account text,
  p_nonce text,
  p_expires_at timestamptz,
  p_signature text
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  permit_id uuid;
  permit_count integer;
begin
  perform pg_advisory_xact_lock(hashtext(p_identity_id_hash), hashtext(p_tag));

  select count(*)::integer into permit_count
  from public.concordium_tag_link_permits
  where identity_id_hash = p_identity_id_hash
    and tag = p_tag
    and created_at > now() - interval '1 hour';

  if permit_count >= 5 then
    raise exception using errcode = 'P0001', message = 'CONCORDIUM_LINK_RATE_LIMIT';
  end if;

  insert into public.concordium_tag_link_permits (
    tag, identity_id_hash, controller_account, nonce, expires_at, signature, status
  ) values (
    p_tag, p_identity_id_hash, p_controller_account, p_nonce, p_expires_at, p_signature, 'issued'
  ) returning id into permit_id;

  return permit_id;
end;
$$;

revoke all on function public.concordium_record_tag_link_permit(text, text, text, text, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.concordium_record_tag_link_permit(text, text, text, text, timestamptz, text)
  to service_role;

comment on table public.concordium_tag_link_permits is
  'Audit of short-lived Concordium Testnet link permits. The deployed NairaTag resolver contract is authoritative.';


-- Source: supabase/migrations/202611240002_concordium_native_tag_claims.sql
-- Native Concordium claims share the global NairaTag namespace.
-- The user's Concordium account is the on-chain identity controller; this
-- migration stores only the public account, tag, and confirmed transaction.

create table if not exists public.concordium_tag_claims (
  clean_tag text primary key check (clean_tag = lower(clean_tag) and clean_tag ~ '^[a-z0-9]+(_?[a-z0-9]+)*$' and char_length(clean_tag) between 3 and 32),
  tag text not null,
  account_address text not null unique check (char_length(account_address) between 20 and 128),
  network text not null default 'Concordium Testnet' check (network = 'Concordium Testnet'),
  tx_hash text not null check (tx_hash ~ '^[0-9a-fA-F]{64}$'),
  claimed_at timestamptz not null default now()
);

create table if not exists public.concordium_tag_claim_reservations (
  clean_tag text primary key check (clean_tag = lower(clean_tag) and clean_tag ~ '^[a-z0-9]+(_?[a-z0-9]+)*$' and char_length(clean_tag) between 3 and 32),
  account_address text not null unique check (char_length(account_address) between 20 and 128),
  identity_id_hash text not null check (identity_id_hash ~ '^[0-9a-f]{64}$'),
  nonce text not null unique check (nonce ~ '^[0-9a-f]{64}$'),
  requester_hash text not null check (requester_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists concordium_tag_claims_claimed_at_idx
  on public.concordium_tag_claims (claimed_at desc);
create index if not exists concordium_tag_claim_reservations_expiry_idx
  on public.concordium_tag_claim_reservations (expires_at);
create index if not exists concordium_tag_claim_reservations_requester_created_idx
  on public.concordium_tag_claim_reservations (requester_hash, created_at desc);

alter table public.concordium_tag_claims enable row level security;
alter table public.concordium_tag_claim_reservations enable row level security;

revoke all on public.concordium_tag_claims from public, anon, authenticated;
grant select on public.concordium_tag_claims to anon, authenticated;
grant all on public.concordium_tag_claims to service_role;
revoke all on public.concordium_tag_claim_reservations from public, anon, authenticated;
grant all on public.concordium_tag_claim_reservations to service_role;

drop policy if exists concordium_tag_claims_public_read on public.concordium_tag_claims;
create policy concordium_tag_claims_public_read
  on public.concordium_tag_claims for select to anon, authenticated using (true);

create or replace function public.concordium_reserve_tag_claim(
  p_tag text,
  p_account_address text,
  p_identity_id_hash text,
  p_nonce text,
  p_expires_at timestamptz,
  p_requester_hash text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_tag text := lower(trim(p_tag));
  v_account text := trim(p_account_address);
  v_existing_tag text;
  v_existing_account text;
begin
  if v_tag is null or v_tag !~ '^[a-z0-9]+(_?[a-z0-9]+)*$' or char_length(v_tag) not between 3 and 32
     or v_account is null or char_length(v_account) not between 20 and 128
     or p_identity_id_hash is null or p_identity_id_hash !~ '^[0-9a-f]{64}$'
     or p_nonce is null or p_nonce !~ '^[0-9a-f]{64}$'
     or p_requester_hash is null or p_requester_hash !~ '^[0-9a-f]{64}$'
     or p_expires_at is null or p_expires_at <= clock_timestamp()
     or p_expires_at > clock_timestamp() + interval '20 minutes' then
    raise exception 'invalid Concordium tag claim reservation';
  end if;

  -- Share these transaction locks with the user_claims trigger below so an
  -- EVM claim and a Concordium claim cannot win the same global tag race.
  perform pg_advisory_xact_lock(hashtextextended('nairatag:tag:' || v_tag, 0));
  perform pg_advisory_xact_lock(hashtextextended('nairatag:concordium-account:' || v_account, 0));
  perform pg_advisory_xact_lock(hashtextextended('nairatag:concordium-requester:' || p_requester_hash, 0));

  delete from public.concordium_tag_claim_reservations
   where expires_at <= clock_timestamp();

  if exists (select 1 from public.user_claims where lower(clean_tag) = v_tag)
     or exists (select 1 from public.concordium_tag_claims where clean_tag = v_tag) then
    return false;
  end if;

  if exists (select 1 from public.user_claims where lower(wallet_address) = lower(v_account))
     or exists (select 1 from public.concordium_tag_claims where lower(account_address) = lower(v_account)) then
    return false;
  end if;

  if (select count(*) from public.concordium_tag_claim_reservations
       where requester_hash = p_requester_hash
         and created_at >= clock_timestamp() - interval '1 hour') >= 20 then
    return false;
  end if;

  select clean_tag, account_address into v_existing_tag, v_existing_account
    from public.concordium_tag_claim_reservations
   where clean_tag = v_tag or lower(account_address) = lower(v_account)
   limit 1 for update;

  if found then
    if v_existing_tag <> v_tag or lower(v_existing_account) <> lower(v_account) then
      return false;
    end if;
    update public.concordium_tag_claim_reservations
       set identity_id_hash = p_identity_id_hash,
           nonce = p_nonce,
           requester_hash = p_requester_hash,
           expires_at = p_expires_at,
           created_at = clock_timestamp()
     where clean_tag = v_tag;
    return true;
  end if;

  insert into public.concordium_tag_claim_reservations
    (clean_tag, account_address, identity_id_hash, nonce, requester_hash, expires_at)
  values (v_tag, v_account, p_identity_id_hash, p_nonce, p_requester_hash, p_expires_at);
  return true;
end;
$$;

create or replace function public.concordium_finalize_tag_claim(
  p_tag text,
  p_account_address text,
  p_tx_hash text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_tag text := lower(trim(p_tag));
  v_account text := trim(p_account_address);
begin
  if v_tag is null or v_tag !~ '^[a-z0-9]+(_?[a-z0-9]+)*$' or char_length(v_tag) not between 3 and 32
     or v_account is null or char_length(v_account) not between 20 and 128
     or p_tx_hash is null or p_tx_hash !~ '^[0-9a-fA-F]{64}$' then
    raise exception 'invalid Concordium tag claim finalization';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('nairatag:tag:' || v_tag, 0));
  perform pg_advisory_xact_lock(hashtextextended('nairatag:concordium-account:' || v_account, 0));

  if exists (select 1 from public.user_claims where lower(clean_tag) = v_tag)
     or exists (select 1 from public.user_claims where lower(wallet_address) = lower(v_account)) then
    return false;
  end if;

  if exists (select 1 from public.concordium_tag_claims where clean_tag = v_tag)
     or exists (select 1 from public.concordium_tag_claims where lower(account_address) = lower(v_account)) then
    -- Idempotent retry for a previously finalized claim.
    return exists (
      select 1 from public.concordium_tag_claims
       where clean_tag = v_tag and lower(account_address) = lower(v_account)
    );
  end if;

  if not exists (
    select 1 from public.concordium_tag_claim_reservations
     where clean_tag = v_tag and lower(account_address) = lower(v_account)
       and expires_at > clock_timestamp()
  ) then
    return false;
  end if;

  insert into public.concordium_tag_claims
    (clean_tag, tag, account_address, network, tx_hash, claimed_at)
  values (v_tag, '₦' || upper(v_tag), v_account, 'Concordium Testnet', lower(p_tx_hash), clock_timestamp());

  delete from public.concordium_tag_claim_reservations
   where clean_tag = v_tag and lower(account_address) = lower(v_account);
  return true;
end;
$$;

-- Protect the shared namespace when existing canonical EVM claims are created.
create or replace function public.prevent_crosschain_duplicate_tag_claim()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_tag text := lower(trim(new.clean_tag));
begin
  if v_tag is null or v_tag = '' then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('nairatag:tag:' || v_tag, 0));

  if exists (select 1 from public.concordium_tag_claims where clean_tag = v_tag)
     or exists (select 1 from public.concordium_tag_claim_reservations
                 where clean_tag = v_tag and expires_at > clock_timestamp()) then
    raise exception 'NairaTag is claimed or reserved by a Concordium account';
  end if;
  return new;
end;
$$;

drop trigger if exists prevent_crosschain_duplicate_tag_claim on public.user_claims;
create trigger prevent_crosschain_duplicate_tag_claim
  before insert or update of clean_tag on public.user_claims
  for each row execute function public.prevent_crosschain_duplicate_tag_claim();

revoke all on function public.concordium_reserve_tag_claim(text, text, text, text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.concordium_finalize_tag_claim(text, text, text) from public, anon, authenticated;
grant execute on function public.concordium_reserve_tag_claim(text, text, text, text, timestamptz, text) to service_role;
grant execute on function public.concordium_finalize_tag_claim(text, text, text) to service_role;



-- Source: app/supabase/migrations/202611260001_concordium_agent_claims.sql
-- V2 ownership: one primary human tag and multiple agent tags per Concordium account.
-- The API uses explicit identity_type arguments; keep V1 human claim calls compatible.

alter table public.concordium_tag_claims
  add column if not exists identity_type text not null default 'human',
  add column if not exists identity_id_hash text;
alter table public.concordium_tag_claim_reservations
  add column if not exists identity_type text not null default 'human';

alter table public.concordium_tag_claims
  drop constraint if exists concordium_tag_claims_account_address_key,
  drop constraint if exists concordium_tag_claims_identity_type_check,
  drop constraint if exists concordium_tag_claims_identity_id_hash_check;
alter table public.concordium_tag_claims
  add constraint concordium_tag_claims_identity_type_check check (identity_type in ('human', 'agent')),
  add constraint concordium_tag_claims_identity_id_hash_check check (identity_id_hash is null or identity_id_hash ~ '^[0-9a-f]{64}$');
alter table public.concordium_tag_claim_reservations
  drop constraint if exists concordium_tag_claim_reservations_account_address_key,
  drop constraint if exists concordium_tag_claim_reservations_identity_type_check,
  drop constraint if exists concordium_tag_claim_reservations_identity_id_hash_check;
alter table public.concordium_tag_claim_reservations
  add constraint concordium_tag_claim_reservations_identity_type_check check (identity_type in ('human', 'agent'));

create unique index if not exists concordium_tag_claims_one_human_per_account_idx
  on public.concordium_tag_claims (lower(account_address)) where identity_type = 'human';
create unique index if not exists concordium_tag_claim_reservations_one_human_per_account_idx
  on public.concordium_tag_claim_reservations (lower(account_address)) where identity_type = 'human';
create index if not exists concordium_tag_claims_account_identity_idx
  on public.concordium_tag_claims (lower(account_address), identity_type, claimed_at desc);

-- An agent claim earns one 10 NTAG reward. This is an outbox, not a balance:
-- the row remains eligible until its sponsored PLT mint reaches finality.
create table if not exists public.concordium_agent_tag_claim_rewards (
  reward_id uuid primary key default gen_random_uuid(),
  clean_tag text not null unique references public.concordium_tag_claims(clean_tag) on delete restrict,
  claim_tx_hash text not null unique check (claim_tx_hash ~ '^[0-9a-f]{64}$'),
  account_address text not null,
  beneficiary_type text not null default 'agent' check (beneficiary_type = 'agent'),
  beneficiary_id text not null,
  amount_atomic numeric(78,0) not null check (amount_atomic = 10000000),
  token_id text not null default 'hh-NTAG',
  token_decimals smallint not null default 6 check (token_decimals = 6),
  governance_account text not null default '4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk',
  status text not null default 'eligible' check (status in ('eligible', 'minting', 'pending', 'minted', 'failed')),
  transaction_hash text check (transaction_hash is null or transaction_hash ~ '^[0-9a-f]{64}$'),
  signed_transaction jsonb,
  lease_token uuid,
  lease_expires_at timestamptz,
  error_code text,
  created_at timestamptz not null default now(),
  minted_at timestamptz
);
create index if not exists concordium_agent_tag_claim_rewards_queue_idx
  on public.concordium_agent_tag_claim_rewards (status, created_at);
create index if not exists concordium_agent_tag_claim_rewards_account_idx
  on public.concordium_agent_tag_claim_rewards (lower(account_address), status);
alter table public.concordium_agent_tag_claim_rewards enable row level security;
revoke all on public.concordium_agent_tag_claim_rewards from public, anon, authenticated;
grant all on public.concordium_agent_tag_claim_rewards to service_role;

drop function if exists public.concordium_reserve_tag_claim(text, text, text, text, timestamptz, text, text); drop function if exists public.concordium_reserve_tag_claim(text, text, text, text, timestamptz, text);
drop function if exists public.concordium_finalize_tag_claim(text, text, text, text, text); drop function if exists public.concordium_finalize_tag_claim(text, text, text);

create function public.concordium_reserve_tag_claim(
  p_tag text, p_account_address text, p_identity_id_hash text, p_nonce text,
  p_expires_at timestamptz, p_requester_hash text, p_identity_type text
)
returns boolean language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_tag text := lower(trim(p_tag));
  v_account text := trim(p_account_address);
  v_type text := lower(trim(p_identity_type));
  v_old_tag text;
  v_old_account text;
  v_old_type text;
begin
  if v_tag is null or v_tag !~ '^[a-z0-9]+(_?[a-z0-9]+)*$' or char_length(v_tag) not between 3 and 32
     or v_account is null or char_length(v_account) not between 20 and 128
     or p_identity_id_hash is null or p_identity_id_hash !~ '^[0-9a-f]{64}$'
     or p_nonce is null or p_nonce !~ '^[0-9a-f]{64}$'
     or p_requester_hash is null or p_requester_hash !~ '^[0-9a-f]{64}$'
     or v_type is null or v_type not in ('human', 'agent')
     or p_expires_at is null or p_expires_at <= clock_timestamp()
     or p_expires_at > clock_timestamp() + interval '20 minutes' then
    raise exception 'invalid Concordium tag claim reservation';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('nairatag:tag:' || v_tag, 0));
  perform pg_advisory_xact_lock(hashtextextended('nairatag:concordium-account:' || lower(v_account), 0));
  perform pg_advisory_xact_lock(hashtextextended('nairatag:concordium-requester:' || p_requester_hash, 0));
  delete from public.concordium_tag_claim_reservations where expires_at <= clock_timestamp();

  if exists (select 1 from public.user_claims where lower(clean_tag) = v_tag)
     or exists (select 1 from public.concordium_tag_claims where clean_tag = v_tag) then return false; end if;
  if v_type = 'human' and (
       exists (select 1 from public.user_claims where lower(wallet_address) = lower(v_account))
       or exists (select 1 from public.concordium_tag_claims where lower(account_address) = lower(v_account) and identity_type = 'human')
       or exists (select 1 from public.concordium_tag_claim_reservations where lower(account_address) = lower(v_account) and identity_type = 'human')
     ) then return false; end if;
  if (select count(*) from public.concordium_tag_claim_reservations
       where requester_hash = p_requester_hash and created_at >= clock_timestamp() - interval '1 hour') >= 20 then return false; end if;

  select clean_tag, account_address, identity_type into v_old_tag, v_old_account, v_old_type
    from public.concordium_tag_claim_reservations
   where clean_tag = v_tag or (v_type = 'human' and identity_type = 'human' and lower(account_address) = lower(v_account))
   limit 1 for update;
  if found then
    if v_old_tag <> v_tag or lower(v_old_account) <> lower(v_account) or v_old_type <> v_type then return false; end if;
    update public.concordium_tag_claim_reservations
       set identity_id_hash = p_identity_id_hash, nonce = p_nonce, requester_hash = p_requester_hash,
           expires_at = p_expires_at, created_at = clock_timestamp()
     where clean_tag = v_tag;
    return true;
  end if;
  insert into public.concordium_tag_claim_reservations
    (clean_tag, account_address, identity_id_hash, nonce, requester_hash, expires_at, identity_type)
  values (v_tag, v_account, p_identity_id_hash, p_nonce, p_requester_hash, p_expires_at, v_type);
  return true;
end;
$$;

-- V1 endpoint supplies the original six RPC arguments and always reserves a human tag.
create function public.concordium_reserve_tag_claim(
  p_tag text, p_account_address text, p_identity_id_hash text, p_nonce text,
  p_expires_at timestamptz, p_requester_hash text
)
returns boolean language sql security definer set search_path = pg_catalog, public as $$
  select public.concordium_reserve_tag_claim(p_tag, p_account_address, p_identity_id_hash, p_nonce, p_expires_at, p_requester_hash, 'human');
$$;

create function public.concordium_finalize_tag_claim(
  p_tag text, p_account_address text, p_identity_id_hash text, p_tx_hash text, p_identity_type text
)
returns boolean language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_tag text := lower(trim(p_tag));
  v_account text := trim(p_account_address);
  v_type text := lower(trim(p_identity_type));
  v_reserved_hash text;
begin
  if v_tag is null or v_tag !~ '^[a-z0-9]+(_?[a-z0-9]+)*$' or char_length(v_tag) not between 3 and 32
     or v_account is null or char_length(v_account) not between 20 and 128
     or p_identity_id_hash is null or p_identity_id_hash !~ '^[0-9a-f]{64}$'
     or p_tx_hash is null or p_tx_hash !~ '^[0-9a-fA-F]{64}$'
     or v_type is null or v_type not in ('human', 'agent') then raise exception 'invalid Concordium tag claim finalization'; end if;

  perform pg_advisory_xact_lock(hashtextextended('nairatag:tag:' || v_tag, 0));
  perform pg_advisory_xact_lock(hashtextextended('nairatag:concordium-account:' || lower(v_account), 0));
  if exists (select 1 from public.user_claims where lower(clean_tag) = v_tag)
     or (v_type = 'human' and exists (select 1 from public.user_claims where lower(wallet_address) = lower(v_account))) then return false; end if;
  if exists (select 1 from public.concordium_tag_claims where clean_tag = v_tag)
     or (v_type = 'human' and exists (select 1 from public.concordium_tag_claims where lower(account_address) = lower(v_account) and identity_type = 'human')) then
    return exists (select 1 from public.concordium_tag_claims where clean_tag = v_tag
       and lower(account_address) = lower(v_account) and identity_type = v_type and lower(tx_hash) = lower(p_tx_hash));
  end if;

  select identity_id_hash into v_reserved_hash from public.concordium_tag_claim_reservations
   where clean_tag = v_tag and lower(account_address) = lower(v_account) and identity_type = v_type
     and expires_at > clock_timestamp() limit 1 for update;
  if not found or v_reserved_hash <> p_identity_id_hash then return false; end if;
  insert into public.concordium_tag_claims
    (clean_tag, tag, account_address, network, tx_hash, claimed_at, identity_type, identity_id_hash)
  values (v_tag, '₦' || upper(v_tag), v_account, 'Concordium Testnet', lower(p_tx_hash), clock_timestamp(), v_type, p_identity_id_hash);
  if v_type = 'agent' then
    insert into public.concordium_agent_tag_claim_rewards
      (clean_tag, claim_tx_hash, account_address, beneficiary_id, amount_atomic)
    values (v_tag, lower(p_tx_hash), v_account, v_tag, 10000000)
    on conflict (clean_tag) do nothing;
  end if;
  delete from public.concordium_tag_claim_reservations where clean_tag = v_tag and lower(account_address) = lower(v_account);
  return true;
end;
$$;

-- V1 endpoint calls with three named args; retrieve identity fields from its reservation.
create function public.concordium_finalize_tag_claim(p_tag text, p_account_address text, p_tx_hash text)
returns boolean language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_identity_hash text;
  v_identity_type text;
begin
  select identity_id_hash, identity_type into v_identity_hash, v_identity_type
    from public.concordium_tag_claim_reservations
   where clean_tag = lower(trim(p_tag)) and lower(account_address) = lower(trim(p_account_address))
     and expires_at > clock_timestamp() limit 1;
  if not found then return false; end if;
  return public.concordium_finalize_tag_claim(p_tag, p_account_address, v_identity_hash, p_tx_hash, v_identity_type);
end;
$$;

revoke all on function public.concordium_reserve_tag_claim(text, text, text, text, timestamptz, text, text) from public, anon, authenticated;
revoke all on function public.concordium_reserve_tag_claim(text, text, text, text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.concordium_finalize_tag_claim(text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.concordium_finalize_tag_claim(text, text, text) from public, anon, authenticated;

create function public.concordium_agent_tag_claim_reward_id(p_tag text, p_account_address text, p_tx_hash text)
returns uuid language sql security definer set search_path = pg_catalog, public as $$
  select reward_id from public.concordium_agent_tag_claim_rewards
   where clean_tag = lower(trim(p_tag)) and lower(account_address) = lower(trim(p_account_address))
     and claim_tx_hash = lower(trim(p_tx_hash))
   limit 1;
$$;

create function public.concordium_agent_tag_lease_reward(p_reward_id uuid, p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_reward public.concordium_agent_tag_claim_rewards%rowtype;
begin
  if p_reward_id is null or p_lease_token is null then raise exception 'invalid reward lease'; end if;
  select * into v_reward from public.concordium_agent_tag_claim_rewards
   where reward_id = p_reward_id for update skip locked;
  if not found or v_reward.status = 'minted' or v_reward.status = 'failed' then
    return jsonb_build_object('status', 'empty');
  end if;
  if v_reward.status = 'minting' and v_reward.lease_expires_at > clock_timestamp()
     and v_reward.lease_token <> p_lease_token then
    return jsonb_build_object('status', 'busy');
  end if;
  update public.concordium_agent_tag_claim_rewards
     set status = 'minting', lease_token = p_lease_token,
         lease_expires_at = clock_timestamp() + interval '2 minutes'
   where reward_id = p_reward_id;
  return jsonb_build_object(
    'status', 'leased', 'rewardId', v_reward.reward_id, 'leaseToken', p_lease_token,
    'rewardStatus', v_reward.status, 'outboxStatus', case when v_reward.signed_transaction is null then 'queued' else 'signed' end,
    'transactionHash', v_reward.transaction_hash, 'signedTransaction', v_reward.signed_transaction,
    'account', v_reward.account_address, 'tokenId', v_reward.token_id,
    'governanceAccount', v_reward.governance_account, 'tokenDecimals', v_reward.token_decimals,
    'amountAtomic', v_reward.amount_atomic::text
  );
end;
$$;

create function public.concordium_agent_tag_prepare_mint(
  p_reward_id uuid, p_lease_token uuid, p_transaction_hash text, p_signed_transaction jsonb
)
returns boolean language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  update public.concordium_agent_tag_claim_rewards
     set transaction_hash = lower(p_transaction_hash), signed_transaction = p_signed_transaction, error_code = null
   where reward_id = p_reward_id and lease_token = p_lease_token and status = 'minting'
     and p_transaction_hash ~ '^[0-9a-fA-F]{64}$' and p_signed_transaction is not null;
  return found;
end;
$$;

create function public.concordium_agent_tag_finish_mint(
  p_reward_id uuid, p_lease_token uuid, p_result text, p_transaction_hash text, p_error_code text
)
returns boolean language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if p_result not in ('minted', 'pending', 'failed') then return false; end if;
  update public.concordium_agent_tag_claim_rewards
     set status = p_result, transaction_hash = coalesce(lower(p_transaction_hash), transaction_hash),
         minted_at = case when p_result = 'minted' then clock_timestamp() else minted_at end,
         error_code = p_error_code, lease_token = null, lease_expires_at = null
   where reward_id = p_reward_id and lease_token = p_lease_token
     and (p_transaction_hash is null or p_transaction_hash ~ '^[0-9a-fA-F]{64}$');
  return found;
end;
$$;

create function public.concordium_agent_tag_retry_expired_mint(
  p_reward_id uuid, p_lease_token uuid, p_transaction_hash text
)
returns boolean language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  update public.concordium_agent_tag_claim_rewards
     set status = 'eligible', transaction_hash = null, signed_transaction = null,
         lease_token = null, lease_expires_at = null, error_code = null
   where reward_id = p_reward_id and lease_token = p_lease_token
     and transaction_hash = lower(p_transaction_hash) and status in ('minting', 'pending');
  return found;
end;
$$;

create function public.concordium_agent_tag_release_mint(p_reward_id uuid, p_lease_token uuid, p_error_code text)
returns boolean language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  update public.concordium_agent_tag_claim_rewards
     set status = case when transaction_hash is null then 'eligible' else 'pending' end,
         error_code = p_error_code, lease_token = null, lease_expires_at = null
   where reward_id = p_reward_id and lease_token = p_lease_token and status = 'minting';
  return found;
end;
$$;

revoke all on function public.concordium_agent_tag_claim_reward_id(text, text, text) from public, anon, authenticated;
revoke all on function public.concordium_agent_tag_lease_reward(uuid, uuid) from public, anon, authenticated;
revoke all on function public.concordium_agent_tag_prepare_mint(uuid, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.concordium_agent_tag_finish_mint(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.concordium_agent_tag_retry_expired_mint(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.concordium_agent_tag_release_mint(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.concordium_agent_tag_claim_reward_id(text, text, text) to service_role;
grant execute on function public.concordium_agent_tag_lease_reward(uuid, uuid) to service_role;
grant execute on function public.concordium_agent_tag_prepare_mint(uuid, uuid, text, jsonb) to service_role;
grant execute on function public.concordium_agent_tag_finish_mint(uuid, uuid, text, text, text) to service_role;
grant execute on function public.concordium_agent_tag_retry_expired_mint(uuid, uuid, text) to service_role;
grant execute on function public.concordium_agent_tag_release_mint(uuid, uuid, text) to service_role;

grant execute on function public.concordium_reserve_tag_claim(text, text, text, text, timestamptz, text, text) to service_role;
grant execute on function public.concordium_reserve_tag_claim(text, text, text, text, timestamptz, text) to service_role;
grant execute on function public.concordium_finalize_tag_claim(text, text, text, text, text) to service_role;
grant execute on function public.concordium_finalize_tag_claim(text, text, text) to service_role;



-- Source: app/supabase/migrations/202611260002_concordium_agent_tag_registry.sql
-- Persist a separate CIS-8004 Agent Registry identity for each NairaTag agent.
-- Agent-card bytes are served by the API so their hash stays identical to the
-- bytes anchored by the on-chain registration transaction.
create unique index if not exists concordium_tag_claims_claim_identity_unique_idx
  on public.concordium_tag_claims (clean_tag, account_address, tx_hash);

create table if not exists public.concordium_agent_tag_registry (
  clean_tag text primary key references public.concordium_tag_claims(clean_tag) on delete restrict,
  account_address text not null check (char_length(account_address) between 20 and 128),
  claim_tx_hash text not null check (claim_tx_hash ~ '^[0-9a-f]{64}$'),
  agent_uri text not null unique check (agent_uri ~ '^https://concordium\.nairatag\.ng/api/concordium-agent-card/[a-z0-9_]+$'),
  card_json text not null check (octet_length(card_json) between 2 and 32768),
  card_hash text not null check (card_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'card_ready' check (status in ('card_ready', 'submitted', 'registered')),
  registration_tx_hash text unique check (registration_tx_hash is null or registration_tx_hash ~ '^[0-9a-f]{64}$'),
  token_id text check (token_id is null or token_id ~ '^[0-9]+$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint concordium_agent_tag_registry_claim_hash_check
    foreign key (clean_tag, account_address, claim_tx_hash)
    references public.concordium_tag_claims(clean_tag, account_address, tx_hash)
    deferrable initially deferred
);

create index if not exists concordium_agent_tag_registry_owner_idx
  on public.concordium_agent_tag_registry (lower(account_address), status);

alter table public.concordium_agent_tag_registry enable row level security;
alter table public.concordium_agent_tag_registry force row level security;
revoke all on public.concordium_agent_tag_registry from public, anon, authenticated;
grant all on public.concordium_agent_tag_registry to service_role;

comment on table public.concordium_agent_tag_registry is
  'Native Concordium agent tags and their durable CIS-8004 registration cards. API only; no browser database access.';


-- Source: app/supabase/migrations/202611260002_concordium_claim_availability_reasons.sql
-- Keep the claim preflight and reservation rules in one database authority.
-- In particular, an account can safely retry its own pending human reservation.

create or replace function public.concordium_check_tag_claim_v2(
  p_tag text,
  p_account_address text,
  p_identity_type text,
  p_requester_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_tag text := lower(trim(p_tag));
  v_account text := trim(p_account_address);
  v_type text := lower(trim(p_identity_type));
begin
  if v_tag is null or v_tag !~ '^[a-z0-9]+(_?[a-z0-9]+)*$' or char_length(v_tag) not between 3 and 32
     or v_account is null or char_length(v_account) not between 20 and 128
     or v_type not in ('human', 'agent')
     or p_requester_hash is null or p_requester_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  if exists (select 1 from public.user_claims where lower(clean_tag) = v_tag)
     or exists (select 1 from public.concordium_tag_claims where lower(clean_tag) = v_tag) then
    return jsonb_build_object('ok', false, 'code', 'tag_claimed');
  end if;

  if v_type = 'human' and (
       exists (select 1 from public.user_claims where lower(wallet_address) = lower(v_account))
       or exists (select 1 from public.concordium_tag_claims
                   where lower(account_address) = lower(v_account) and identity_type = 'human')
     ) then
    return jsonb_build_object('ok', false, 'code', 'human_tag_exists');
  end if;

  if exists (select 1 from public.concordium_tag_claim_reservations
              where clean_tag = v_tag and expires_at > clock_timestamp()
                and lower(account_address) = lower(v_account) and identity_type = v_type) then
    return jsonb_build_object('ok', true, 'code', 'pending_same_claim');
  end if;

  if exists (select 1 from public.concordium_tag_claim_reservations
              where clean_tag = v_tag and expires_at > clock_timestamp()) then
    return jsonb_build_object('ok', false, 'code', 'tag_reserved');
  end if;

  if v_type = 'human' and exists (
       select 1 from public.concordium_tag_claim_reservations
        where lower(account_address) = lower(v_account) and identity_type = 'human'
          and expires_at > clock_timestamp()
     ) then
    return jsonb_build_object('ok', false, 'code', 'human_claim_pending');
  end if;

  if not exists (select 1 from public.concordium_tag_claim_reservations
                  where clean_tag = v_tag and lower(account_address) = lower(v_account)
                    and identity_type = v_type and expires_at > clock_timestamp())
     and (select count(*) from public.concordium_tag_claim_reservations
           where requester_hash = p_requester_hash
             and created_at >= clock_timestamp() - interval '1 hour') >= 20 then
    return jsonb_build_object('ok', false, 'code', 'claim_rate_limited');
  end if;

  return jsonb_build_object('ok', true, 'code', 'available');
end;
$$;

create or replace function public.concordium_reserve_tag_claim_detailed(
  p_tag text,
  p_account_address text,
  p_identity_id_hash text,
  p_nonce text,
  p_expires_at timestamptz,
  p_requester_hash text,
  p_identity_type text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_tag text := lower(trim(p_tag));
  v_account text := trim(p_account_address);
  v_type text := lower(trim(p_identity_type));
  v_status jsonb;
begin
  if v_tag is null or v_tag !~ '^[a-z0-9]+(_?[a-z0-9]+)*$' or char_length(v_tag) not between 3 and 32
     or v_account is null or char_length(v_account) not between 20 and 128
     or p_identity_id_hash is null or p_identity_id_hash !~ '^[0-9a-f]{64}$'
     or p_nonce is null or p_nonce !~ '^[0-9a-f]{64}$'
     or p_requester_hash is null or p_requester_hash !~ '^[0-9a-f]{64}$'
     or v_type not in ('human', 'agent')
     or p_expires_at is null or p_expires_at <= clock_timestamp()
     or p_expires_at > clock_timestamp() + interval '20 minutes' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('nairatag:tag:' || v_tag, 0));
  perform pg_advisory_xact_lock(hashtextextended('nairatag:concordium-account:' || lower(v_account), 0));
  perform pg_advisory_xact_lock(hashtextextended('nairatag:concordium-requester:' || p_requester_hash, 0));
  delete from public.concordium_tag_claim_reservations where expires_at <= clock_timestamp();

  v_status := public.concordium_check_tag_claim_v2(v_tag, v_account, v_type, p_requester_hash);
  if coalesce((v_status->>'ok')::boolean, false) is not true then
    return v_status;
  end if;

  update public.concordium_tag_claim_reservations
     set identity_id_hash = p_identity_id_hash,
         nonce = p_nonce,
         requester_hash = p_requester_hash,
         expires_at = p_expires_at,
         created_at = clock_timestamp()
   where clean_tag = v_tag and lower(account_address) = lower(v_account) and identity_type = v_type;
  if found then
    return jsonb_build_object('ok', true, 'code', 'reservation_refreshed');
  end if;

  insert into public.concordium_tag_claim_reservations
    (clean_tag, account_address, identity_id_hash, nonce, requester_hash, expires_at, identity_type)
  values (v_tag, v_account, p_identity_id_hash, p_nonce, p_requester_hash, p_expires_at, v_type);
  return jsonb_build_object('ok', true, 'code', 'reserved');
end;
$$;

revoke all on function public.concordium_check_tag_claim_v2(text, text, text, text) from public, anon, authenticated;
revoke all on function public.concordium_reserve_tag_claim_detailed(text, text, text, text, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.concordium_check_tag_claim_v2(text, text, text, text) to service_role;
grant execute on function public.concordium_reserve_tag_claim_detailed(text, text, text, text, timestamptz, text, text) to service_role;


-- Source: app/supabase/migrations/20261124_concordium_sponsor_limits.sql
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


-- Source: app/supabase/migrations/202612090001_concordium_identity_verification.sql
-- Store one-use Concordium ID proof challenges and verified, tag-scoped results.
-- Browser clients have no direct access; the API uses the Supabase service role.

create table if not exists public.concordium_identity_challenges (
  challenge text primary key check (challenge ~ '^[0-9a-f]{64}$'),
  concordium_account text not null check (char_length(concordium_account) between 20 and 128),
  subject_ref text not null check (subject_ref ~ '^[a-z0-9][a-z0-9:_-]{0,198}[a-z0-9_]?$'),
  agent_badge text not null check (agent_badge ~ '^[1-9A-HJ-NP-Za-km-z]{10,64}$'),
  statement jsonb not null,
  message text not null check (char_length(message) between 1 and 2048),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists concordium_identity_challenges_expiry_idx
  on public.concordium_identity_challenges (expires_at);

create table if not exists public.concordium_human_verifications (
  concordium_account text not null check (char_length(concordium_account) between 20 and 128),
  subject_ref text not null check (subject_ref ~ '^[a-z0-9][a-z0-9:_-]{0,198}[a-z0-9_]?$'),
  agent_badge text not null check (agent_badge ~ '^[1-9A-HJ-NP-Za-km-z]{10,64}$'),
  proof_hash text not null check (proof_hash ~ '^[0-9a-f]{64}$'),
  statement jsonb not null,
  verifier text not null,
  verifier_block jsonb,
  verified_at timestamptz not null default now(),
  primary key (concordium_account, subject_ref)
);

create index if not exists concordium_human_verifications_badge_idx
  on public.concordium_human_verifications (agent_badge, verified_at desc);

alter table public.concordium_identity_challenges enable row level security;
alter table public.concordium_identity_challenges force row level security;
alter table public.concordium_human_verifications enable row level security;
alter table public.concordium_human_verifications force row level security;
revoke all on public.concordium_identity_challenges from public, anon, authenticated;
revoke all on public.concordium_human_verifications from public, anon, authenticated;
grant all on public.concordium_identity_challenges to service_role;
grant all on public.concordium_human_verifications to service_role;

create or replace function public.concordium_consume_human_proof_challenge(
  p_challenge text,
  p_concordium_account text,
  p_agent_badge text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_row public.concordium_identity_challenges%rowtype;
begin
  update public.concordium_identity_challenges
     set consumed_at = clock_timestamp()
   where challenge = p_challenge
     and concordium_account = p_concordium_account
     and agent_badge = p_agent_badge
     and consumed_at is null
     and expires_at > clock_timestamp()
   returning * into v_row;

  if not found then return null; end if;

  return jsonb_build_object(
    'challenge', v_row.challenge,
    'account', v_row.concordium_account,
    'agentBadge', v_row.agent_badge
  );
end;
$$;

revoke all on function public.concordium_consume_human_proof_challenge(text, text, text) from public, anon, authenticated;
grant execute on function public.concordium_consume_human_proof_challenge(text, text, text) to service_role;

COMMIT;

SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('user_claims','concordium_tag_claims','concordium_tag_claim_reservations','concordium_agent_tag_claim_rewards','concordium_agent_tag_registry','concordium_sponsor_requests','concordium_identity_challenges','concordium_human_verifications','concordium_tag_link_permits') ORDER BY table_name;
