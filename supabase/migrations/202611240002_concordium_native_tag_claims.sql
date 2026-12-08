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

