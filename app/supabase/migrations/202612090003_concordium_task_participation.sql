begin;

create table if not exists public.concordium_task_action_challenges (
  challenge_hash text primary key check (challenge_hash ~ '^[0-9a-f]{64}$'),
  message_hash text not null check (message_hash ~ '^[0-9a-f]{64}$'),
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  task_id text not null check (char_length(task_id) between 1 and 128),
  action text not null check (action in ('read', 'start', 'submit')),
  concordium_account text not null check (char_length(concordium_account) between 20 and 128),
  subject_ref text not null check (subject_ref ~ '^[a-z0-9][a-z0-9:_-]{0,198}[a-z0-9_]?$'),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists concordium_task_action_challenges_expiry_idx
  on public.concordium_task_action_challenges (expires_at);

create table if not exists public.concordium_task_participation (
  task_id text not null check (char_length(task_id) between 1 and 128),
  concordium_account text not null check (char_length(concordium_account) between 20 and 128),
  subject_ref text not null check (subject_ref ~ '^[a-z0-9][a-z0-9:_-]{0,198}[a-z0-9_]?$'),
  status text not null check (status in ('in_progress', 'submitted')),
  submission_deliverable text,
  started_at timestamptz not null default now(),
  submitted_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (task_id, concordium_account),
  check ((status = 'in_progress' and submitted_at is null)
      or (status = 'submitted' and submitted_at is not null and submission_deliverable is not null))
);

create index if not exists concordium_task_participation_account_idx
  on public.concordium_task_participation (concordium_account, subject_ref, updated_at desc);

alter table public.concordium_task_action_challenges enable row level security;
alter table public.concordium_task_action_challenges force row level security;
alter table public.concordium_task_participation enable row level security;
alter table public.concordium_task_participation force row level security;
revoke all on public.concordium_task_action_challenges from public, anon, authenticated;
revoke all on public.concordium_task_participation from public, anon, authenticated;
grant all on public.concordium_task_action_challenges to service_role;
grant all on public.concordium_task_participation to service_role;

create or replace function public.concordium_apply_task_action(
  p_challenge_hash text,
  p_message_hash text,
  p_payload_hash text,
  p_task_id text,
  p_action text,
  p_concordium_account text,
  p_subject_ref text,
  p_submission_deliverable text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_challenge public.concordium_task_action_challenges%rowtype;
  v_progress public.concordium_task_participation%rowtype;
begin
  select * into v_challenge
    from public.concordium_task_action_challenges
   where challenge_hash = p_challenge_hash
     and message_hash = p_message_hash
     and payload_hash = p_payload_hash
     and task_id = p_task_id
     and action = p_action
     and concordium_account = p_concordium_account
     and subject_ref = p_subject_ref
     and consumed_at is null
     and expires_at > clock_timestamp()
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'challenge_expired');
  end if;

  if p_action = 'read' then
    update public.concordium_task_action_challenges
       set consumed_at = clock_timestamp()
     where challenge_hash = p_challenge_hash;
    return jsonb_build_object('ok', true, 'action', 'read');
  elsif p_action = 'start' then
    select * into v_progress
      from public.concordium_task_participation
     where task_id = p_task_id and concordium_account = p_concordium_account
     for update;

    if found and v_progress.status <> 'in_progress' then
      return jsonb_build_object('ok', false, 'code', 'task_already_submitted');
    end if;

    insert into public.concordium_task_participation
      (task_id, concordium_account, subject_ref, status)
    values
      (p_task_id, p_concordium_account, p_subject_ref, 'in_progress')
    on conflict (task_id, concordium_account) do update
      set subject_ref = excluded.subject_ref,
          updated_at = clock_timestamp()
      where public.concordium_task_participation.status = 'in_progress'
    returning * into v_progress;
  elsif p_action = 'submit' then
    if length(coalesce(p_submission_deliverable, '')) < 8
       or length(p_submission_deliverable) > 4000 then
      return jsonb_build_object('ok', false, 'code', 'invalid_submission');
    end if;

    update public.concordium_task_participation
       set status = 'submitted',
           submission_deliverable = p_submission_deliverable,
           submitted_at = clock_timestamp(),
           updated_at = clock_timestamp()
     where task_id = p_task_id
       and concordium_account = p_concordium_account
       and subject_ref = p_subject_ref
       and status = 'in_progress'
    returning * into v_progress;

    if not found then
      return jsonb_build_object('ok', false, 'code', 'task_not_in_progress');
    end if;
  else
    return jsonb_build_object('ok', false, 'code', 'invalid_action');
  end if;

  update public.concordium_task_action_challenges
     set consumed_at = clock_timestamp()
   where challenge_hash = p_challenge_hash;

  return jsonb_build_object(
    'ok', true,
    'progress', jsonb_build_object(
      'taskId', v_progress.task_id,
      'status', v_progress.status,
      'submissionDeliverable', v_progress.submission_deliverable,
      'startedAt', v_progress.started_at,
      'submittedAt', v_progress.submitted_at
    )
  );
end;
$$;

revoke all on function public.concordium_apply_task_action(text, text, text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.concordium_apply_task_action(text, text, text, text, text, text, text, text)
  to service_role;

commit;
