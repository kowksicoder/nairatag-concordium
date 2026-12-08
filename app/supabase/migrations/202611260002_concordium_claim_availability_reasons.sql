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
