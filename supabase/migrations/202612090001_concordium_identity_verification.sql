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
