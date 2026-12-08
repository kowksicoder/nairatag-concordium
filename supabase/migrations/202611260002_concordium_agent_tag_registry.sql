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

