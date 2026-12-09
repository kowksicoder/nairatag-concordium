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
