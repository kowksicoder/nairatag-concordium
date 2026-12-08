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

