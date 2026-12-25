-- Recovering a Hub from its backup without linking its nodes again (docs/FEDERATION-DESIGN.md, 8.2).

-- Where this database lives: a copy of it that is restored lives somewhere else, and is noticed.
alter table federation_self add column if not exists home text;
-- When it was, and until when what it holds goes; until somebody has looked at it.
alter table federation_self add column if not exists restored_at timestamptz;
alter table federation_self add column if not exists restored_from timestamptz;
-- When the recovery code was last used, in milliseconds. Its public half is recovery_public_key.
alter table federation_self add column if not exists recovered_at bigint not null default 0;

-- On a node: the public half of its Hub's recovery code, taken once and never replaced, and the
-- last use of it that was followed.
alter table federation_link add column if not exists recovery_key text;
alter table federation_link add column if not exists recovered_at bigint not null default 0;
