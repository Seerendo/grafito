-- Inventario left Grafito, which manages documents. What it left in the tables of everybody goes.
-- Its own go too, unless something was written in them: that is not deleted without anybody asking
-- for it. Those kept no longer stop an organization from being deleted.
delete from app_role_permission where permission_key like 'stock.%';
delete from app_permission where key like 'stock.%';
delete from app_plugin where id = 'inventario';
delete from module_org where module_id = 'inventario';
delete from notice where kind = 'stock-low';
do $$
declare
  held boolean := false;
begin
  if to_regclass('stock_item') is null then
    return;
  end if;
  execute 'select exists (select 1 from stock_item) or exists (select 1 from stock_place)' into held;
  if held then
    raise notice 'Inventario: there is something in it, and its tables stay.';
    alter table stock_place drop constraint if exists stock_place_org_id_fkey;
    alter table stock_item drop constraint if exists stock_item_org_id_fkey;
    alter table stock_move drop constraint if exists stock_move_org_id_fkey;
    return;
  end if;
  drop table if exists stock_move, stock_level, stock_item, stock_place;
end $$;
