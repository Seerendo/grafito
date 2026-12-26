-- MCP between instances (docs/FEDERATION-MCP-DESIGN.md). Empty and off while nobody turns it on.

-- Whether the people of that instance may read here with an assistant.
alter table federation_peer add column if not exists agents boolean not null default false;

-- Whether a second factor was used at home for the last visit.
alter table federation_guest add column if not exists second_factor boolean not null default false;

-- What an assistant of somebody of another instance signs in with. Apart from api_token, that is
-- for the people of here: it serves for one door, that only reads, and always ends.
create table if not exists federation_agent_key (
  id uuid primary key,
  guest_id uuid not null references federation_guest (id) on delete cascade,
  name text not null,
  prefix text not null,
  key_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_used_at timestamptz,
  constraint agent_key_ends check (expires_at <= created_at + interval '30 days 1 hour')
);
create index if not exists federation_agent_key_guest_idx on federation_agent_key (guest_id);
