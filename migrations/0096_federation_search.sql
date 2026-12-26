-- Search between instances (docs/FEDERATION-SEARCH-DESIGN.md): whether that instance answers one,
-- from its signed card. An instance of before does not say it.
alter table federation_peer add column if not exists search boolean not null default false;
