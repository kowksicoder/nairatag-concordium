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
