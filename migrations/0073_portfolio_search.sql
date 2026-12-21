-- Finding a portfolio by a piece of its name in the administration of space, without reading
-- everybody's.
create index if not exists vault_portfolio_name_trgm on vault_portfolio
  using gin (lower(name) gin_trgm_ops) where not deleted;
