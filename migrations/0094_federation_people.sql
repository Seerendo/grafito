-- People of other instances (docs/FEDERATION-PEOPLE-DESIGN.md). Empty while nobody turns it on.

-- Whether this instance shows its card to the others its Hub introduces it to.
alter table federation_self add column if not exists people boolean not null default false;
-- On a node: the introductions it holds, so that the Hub sends them only when they change.
alter table federation_link add column if not exists peers_digest text not null default '';

-- On the Hub ------------------------------------------------------------------------------------

-- What an instance says of itself, signed by it: the Hub hands it over as it is.
create table if not exists federation_card (
  instance_id uuid primary key,
  card text not null,
  -- What each of its keys signed about the next one.
  keys jsonb not null default '[]',
  updated_at timestamptz not null default now()
);

create table if not exists federation_introduction (
  a uuid not null,
  b uuid not null,
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (a, b),
  check (a < b)
);

-- What one instance tells another, on its way.
create table if not exists federation_post (
  id uuid not null,
  from_id uuid not null,
  to_id uuid not null,
  token text not null,
  created_at timestamptz not null default now(),
  primary key (from_id, id)
);
create index if not exists federation_post_to on federation_post (to_id, created_at);

-- On each instance ------------------------------------------------------------------------------

-- Another one that the Hub introduced.
create table if not exists federation_peer (
  instance_id uuid primary key,
  name text not null default '',
  url text not null default '',
  -- The key of its last card, and the one compared by an administrator here, which is the only
  -- one believed. They are the same unless the new one does not follow from the other.
  card_key text not null,
  card_at bigint not null default 0,
  public_key text,
  introduced boolean not null default true,
  renewed_at timestamptz not null default now(),
  -- Ours may go there; theirs may come here.
  outgoing boolean not null default false,
  incoming boolean not null default false,
  approval boolean not null default true,
  second_factor boolean not null default false,
  -- When that instance ended all the visits of its people, in seconds.
  ended_at bigint not null default 0,
  accepted_by text not null default '',
  created_at timestamptz not null default now()
);

-- Who somebody of here is for another instance: a different id for each one.
create table if not exists federation_subject (
  sub uuid primary key,
  instance_id uuid not null,
  user_id text references "user" (id) on delete set null,
  -- The name of the other instance when they agreed: with another one they are asked again.
  agreed_name text not null default '',
  agreed_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  ended_at bigint,
  unique (instance_id, user_id)
);

-- Somebody of another instance, here.
create table if not exists federation_guest (
  id uuid primary key,
  instance_id uuid not null,
  sub uuid not null,
  name text not null,
  user_id text unique references "user" (id) on delete cascade,
  state text not null check (state in ('waiting', 'admitted', 'closed')),
  -- The visit ends then, whatever its use (server/lease.ts).
  until timestamptz,
  -- When the last token taken was signed, and when their instance ended it, in seconds.
  token_at bigint not null default 0,
  ended_at bigint not null default 0,
  decided_by text not null default '',
  created_at timestamptz not null default now(),
  unique (instance_id, sub)
);

-- What is to be told to another instance, until it says that it has it.
create table if not exists federation_letter (
  id uuid primary key,
  to_id uuid not null,
  -- 'ending': the visits of `sub`, or of everybody when it is null, are over. 'ended': `re` is known.
  kind text not null check (kind in ('ending', 'ended')),
  sub uuid,
  re uuid,
  at bigint not null,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

-- The limit of whoever is of another instance ---------------------------------------------------

-- Each instance has a role of its own for its people, and it can only allow this. The list is
-- also in src/domain/federation/guests.ts; tests/server/federation/guests.test.ts compares them.
alter table app_role_permission add constraint guest_role_limit check (
  role_id not like 'guest:%' or permission_key in (
    'notes.read', 'notes.create', 'notes.edit', 'notes.delete', 'files.upload', 'files.download',
    'graph.view', 'calendar.use', 'chat.use', 'calls.use'
  )
);
-- They have that role, and nobody else has it.
alter table app_user_role add constraint guest_role_only check (
  (source = 'federation') = (role_id like 'guest:%')
);

-- They run no workspace nor organization: whoever is given it only edits.
create or replace function guest_runs_nothing() returns trigger as $$
begin
  if new.access = 'admin' and exists (
    select 1 from app_user_role where user_id = new.user_id and source = 'federation'
  ) then
    new.access := 'edit';
  end if;
  return new;
end;
$$ language plpgsql;
drop trigger if exists guest_runs_nothing on share_grant;
create trigger guest_runs_nothing before insert or update of access on share_grant
  for each row execute function guest_runs_nothing();
drop trigger if exists guest_runs_nothing on share_org_member;
create trigger guest_runs_nothing before insert or update of access on share_org_member
  for each row execute function guest_runs_nothing();

-- The same through an organization, whose grant may be to administer (0074).
create or replace function share_org_level(
  share text, org text, person text, granted text, member text
) returns int as $$
  select case when least(level, share_rank(granted)) = 3 and exists (
      select 1 from app_user_role where user_id = person and source = 'federation'
    ) then 2 else least(level, share_rank(granted)) end
  from (select share_rank(coalesce(
      (select m.access from share_org_member m
        where m.share_id = share and m.org_id = org and m.user_id = person),
      member,
      granted)) as level) as own
$$ language sql stable;
