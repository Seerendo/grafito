-- Inventario: what each organization keeps and where. Off until it is turned on, and only for
-- administrators until a role is given it.
insert into app_plugin (id, name, description, enabled, built_in) values
  ('inventario', 'Inventario', 'Artículos, almacenes y existencias', false, true)
on conflict (id) do nothing;

insert into app_permission (key, label, description, area, sort) values
  ('stock.use', 'Ver', 'Ver los artículos y las existencias de sus organizaciones', 'Inventario', 90),
  ('stock.move', 'Registrar movimientos', 'Registrar entradas, salidas, traslados y recuentos', 'Inventario', 91),
  ('stock.manage', 'Configurar', 'Crear y cambiar artículos y almacenes', 'Inventario', 92)
on conflict (key) do nothing;
insert into app_role_permission (role_id, permission_key)
select 'admin', key from app_permission where key like 'stock.%' on conflict do nothing;

create table if not exists stock_place (
  id text primary key, org_id text not null references app_org(id) on delete restrict,
  name text not null, archived boolean not null default false, created_at bigint not null
);
create unique index if not exists stock_place_name on stock_place (org_id, lower(name));

create table if not exists stock_item (
  id text primary key, org_id text not null references app_org(id) on delete restrict,
  code text not null, name text not null, unit text not null default '',
  -- Below it, whoever keeps the stock is told.
  minimum numeric(15, 3) check (minimum > 0),
  archived boolean not null default false, version integer not null default 1,
  created_at bigint not null, updated_at bigint not null
);
create unique index if not exists stock_item_code on stock_item (org_id, lower(code));

-- What there is of each item in each place. Only a movement changes it.
create table if not exists stock_level (
  item_id text not null references stock_item(id) on delete cascade,
  place_id text not null references stock_place(id) on delete cascade,
  quantity numeric(15, 3) not null check (quantity >= 0),
  primary key (item_id, place_id)
);
create index if not exists stock_level_place on stock_level (place_id);

-- They are never changed nor deleted: a mistake is put right with another one.
create table if not exists stock_move (
  id text primary key, seq bigint generated always as identity,
  org_id text not null references app_org(id) on delete restrict,
  item_id text not null references stock_item(id) on delete cascade,
  kind text not null check (kind in ('in', 'out', 'transfer', 'count')),
  -- A count that finds more comes from nowhere, and one that finds less goes nowhere.
  from_id text references stock_place(id) on delete cascade,
  to_id text references stock_place(id) on delete cascade,
  quantity numeric(15, 3) not null check (quantity >= 0),
  reason text not null default '',
  actor_id text references "user"(id) on delete set null, actor_name text not null,
  created_at bigint not null
);
create index if not exists stock_move_org on stock_move (org_id, seq desc);
create index if not exists stock_move_item on stock_move (item_id, seq desc);
create index if not exists stock_move_actor on stock_move (actor_id) where actor_id is not null;
