-- What an organization's administrators give each of its people of what was shared with the
-- organization, and what a public folder link leaves out (src/server/share-admin.ts).
--
-- An organization's administrators are those who run its workspace (an 'admin' grant on the
-- workspace's share) and the system administrators. They never give more than the organization
-- was given: the level that counts is always the lesser of the two.

-- What everyone of the organization gets of this share, unless they have a row of their own in
-- share_org_member. Null: what the organization was given. 'none': only those chosen.
alter table share_org_grant add column if not exists member_access text
  check (member_access in ('none', 'read', 'edit', 'admin'));

-- What one person of the organization gets of a share given to the organization.
create table if not exists share_org_member (
  share_id text not null references share_item (id) on delete cascade,
  org_id text not null,
  user_id text not null,
  access text not null check (access in ('none', 'read', 'edit', 'admin')),
  granted_at bigint not null default 0,
  primary key (share_id, org_id, user_id)
);
create index if not exists share_org_member_user on share_org_member (user_id);

create or replace function share_rank(access text) returns int as $$
  select case access when 'admin' then 3 when 'edit' then 2 when 'read' then 1 else 0 end
$$ language sql immutable;

-- The level (0 none, 1 read, 2 edit, 3 admin) a person has of a share through one organization
-- grant: their own row, else the organization's default for its people, else the grant's; never
-- above the grant's.
create or replace function share_org_level(
  share text, org text, person text, granted text, member text
) returns int as $$
  select least(
    share_rank(coalesce(
      (select m.access from share_org_member m
        where m.share_id = share and m.org_id = org and m.user_id = person),
      member,
      granted)),
    share_rank(granted))
$$ language sql stable;

-- A document or folder that a public folder link does not show, though it is inside it.
create table if not exists share_public_exclusion (
  share_id text not null references share_item (id) on delete cascade,
  kind text not null check (kind in ('document', 'portfolio')),
  target_id text not null,
  primary key (share_id, kind, target_id)
);
